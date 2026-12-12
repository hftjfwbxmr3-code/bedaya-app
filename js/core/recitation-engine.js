/**
 * Bedaya Pure Quran Recitation & Silent Memorization Engine
 * Zero DOM dependencies — tested in Node.js & Browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BedayaRecitationEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function normalizeArabicQuran(text) {
    if (!text) return '';
    return String(text)
      // Remove Tashkeel, Quranic annotation marks, and Tatweel
      .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
      // Normalize Alef variants (including Alef Wasla \u0671)
      .replace(/[\u0622\u0623\u0625\u0671]/g, 'ا')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      // Normalize Ta Marbuta & Alef Maqsura for forgiving spoken matching
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      // Remove punctuation and non-Arabic/space characters
      .replace(/[^\u0621-\u064A\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function tokenizeWords(text) {
    const raw = String(text || '').trim().split(/\s+/).filter(Boolean);
    return raw.map((w, idx) => ({
      index: idx,
      raw: w,
      norm: normalizeArabicQuran(w)
    })).filter(item => item.norm.length > 0);
  }

  function pickRandomChallenge(surahs, options) {
    const opts = options || {};
    const list = Array.isArray(surahs) ? surahs : [];
    if (list.length === 0) return null;

    // Filter by scope: 'surah' (specific surahNumber), 'juz_amma' (78..114), or 'all'
    let pool = list;
    if (opts.scope === 'surah' && opts.surahNumber) {
      pool = list.filter(s => Number(s.number) === Number(opts.surahNumber));
    } else if (opts.scope === 'juz_amma') {
      pool = list.filter(s => Number(s.number) >= 78 && Number(s.number) <= 114);
    }
    if (pool.length === 0) pool = list;

    const surah = pool[Math.floor(Math.random() * pool.length)];
    const ayahs = Array.isArray(surah.ayahs) ? surah.ayahs : [];
    if (ayahs.length === 0) return null;

    const count = Math.min(ayahs.length, Math.max(1, Number(opts.ayahCount || 3)));
    const maxStart = Math.max(0, ayahs.length - count);
    const startIndex = Math.floor(Math.random() * (maxStart + 1));
    const slice = ayahs.slice(startIndex, startIndex + count);

    const stripLeadingBasmala = (surahNum, ayahNum, text) => {
      if (surahNum === 1 || surahNum === 9 || ayahNum !== 1) return text;
      const parts = String(text || '').trim().split(/\s+/);
      if (parts.length > 4) {
        const firstFour = parts.slice(0, 4).map(normalizeArabicQuran).join(' ');
        if (firstFour === 'بسم الله الرحمن الرحيم') {
          return parts.slice(4).join(' ');
        }
      }
      return text;
    };

  
  return {
      surahNumber: surah.number,
      surahName: surah.name,
      startIndex,
      ayahs: slice.map(a => ({
        numberInSurah: a.numberInSurah,
        text: stripLeadingBasmala(surah.number, a.numberInSurah, a.text)
      }))
    };
  }

  /**
   * Forgiving sequential matcher for browser Web Speech API transcripts.
   * Advances matchedCount whenever spoken words match upcoming target words.
   */
  function evaluateSpokenTranscript(targetWords, spokenText, currentMatchedCount) {
    const target = Array.isArray(targetWords) ? targetWords : [];
    const spoken = tokenizeWords(spokenText);
    let cursor = Math.max(0, Math.min(target.length, Number(currentMatchedCount || 0)));

    for (let i = 0; i < spoken.length && cursor < target.length; i++) {
      const sp = spoken[i].norm;
      if (!sp) continue;

      const tw0 = target[cursor].norm;
      const isClose = (a, b) => a === b || (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a)));
      if (isClose(tw0, sp)) {
        cursor += 1;
      } else if (cursor + 1 < target.length && isClose(target[cursor + 1].norm, sp)) {
        cursor += 2;
      } else if (cursor + 2 < target.length && isClose(target[cursor + 2].norm, sp)) {
        cursor += 3;
      }
    }

    return {
      matchedCount: cursor,
      totalWords: target.length,
      completed: target.length > 0 && cursor >= target.length,
      pct: target.length > 0 ? Math.min(100, Math.round((cursor / target.length) * 100)) : 0
    };
  }

  /**
   * Builds a 4-option offline fill-in-the-last-word quiz for a given ayah.
   */
  function buildSilentQuizQuestion(ayah, allSurahs) {
    const words = String(ayah?.text || '').trim().split(/\s+/).filter(Boolean);
    if (words.length < 3) return null;

    const correctWord = words[words.length - 1];
    const correctNorm = normalizeArabicQuran(correctWord);
    const promptText = words.slice(0, -1).join(' ') + ' ......';

    const distractors = [];
    const seen = new Set([correctNorm]);
    const poolSurahs = Array.isArray(allSurahs) ? allSurahs : [];

    // Collect candidate ending words from nearby/random ayahs
    let attempts = 0;
    while (distractors.length < 3 && attempts < 120 && poolSurahs.length > 0) {
      attempts++;
      const s = poolSurahs[Math.floor(Math.random() * poolSurahs.length)];
      if (!s || !Array.isArray(s.ayahs) || s.ayahs.length === 0) continue;
      const a = s.ayahs[Math.floor(Math.random() * s.ayahs.length)];
      const wList = String(a?.text || '').trim().split(/\s+/).filter(Boolean);
      if (wList.length === 0) continue;
      const candidate = wList[wList.length - 1];
      const candNorm = normalizeArabicQuran(candidate);
      if (candNorm.length >= 2 && !seen.has(candNorm)) {
        seen.add(candNorm);
        distractors.push(candidate);
      }
    }

    const fallbackWords = ['العليم', 'الحكيم', 'الرحيم', 'القدير', 'المبين'];
    for (const fw of fallbackWords) {
      if (distractors.length >= 3) break;
      const fn = normalizeArabicQuran(fw);
      if (!seen.has(fn)) {
        seen.add(fn);
        distractors.push(fw);
      }
    }

    const options = [correctWord, ...distractors.slice(0, 3)];
    // Deterministic or random shuffle
    for (let i = options.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [options[i], options[j]] = [options[j], options[i]];
    }

    return {
      promptText,
      correctWord,
      options
    };
  }

  /**
   * Builds a 4-option word-by-word quiz for index wordIdx in targetWords.
   */
  function buildWordStepQuiz(targetWords, wordIdx, allSurahs) {
    const words = Array.isArray(targetWords) ? targetWords : [];
    if (wordIdx < 0 || wordIdx >= words.length) return null;

    const correctWord = words[wordIdx].raw;
    const correctNorm = words[wordIdx].norm;
    const promptWords = words.slice(Math.max(0, wordIdx - 5), wordIdx).map(w => w.raw);
    const promptText = promptWords.length ? `${promptWords.join(' ')} ......` : '......';

    const distractors = [];
    const seen = new Set([correctNorm]);
    const pool = Array.isArray(allSurahs) ? allSurahs : [];

    for (let tries = 0; tries < 100 && distractors.length < 3; tries++) {
      const s = pool[Math.floor(Math.random() * pool.length)];
      const a = s?.ayahs?.[Math.floor(Math.random() * (s.ayahs?.length || 1))];
      if (!a?.text) continue;
      const candWords = String(a.text).trim().split(/\s+/).filter(Boolean);
      const cand = candWords[Math.floor(Math.random() * candWords.length)];
      if (!cand) continue;
      const norm = normalizeArabicQuran(cand);
      if (norm && norm.length >= 2 && !seen.has(norm)) {
        seen.add(norm);
        distractors.push(cand);
      }
    }

    const fallback = ['اللَّهِ', 'الْحَكِيمُ', 'عَلِيمٌ', 'رَحِيمٌ', 'الْأَرْضِ', 'السَّمَاوَاتِ'];
    for (const fb of fallback) {
      if (distractors.length >= 3) break;
      const n = normalizeArabicQuran(fb);
      if (!seen.has(n)) {
        seen.add(n);
        distractors.push(fb);
      }
    }

    const options = [correctWord, ...distractors.slice(0, 3)];
    for (let i = options.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [options[i], options[j]] = [options[j], options[i]];
    }

    return {
      wordIdx,
      totalWords: words.length,
      promptText,
      correctWord,
      options
    };
  }


  function buildCustomChallenge(surahs, options) {
    const opts = options || {};
    const list = Array.isArray(surahs) ? surahs : [];
    if (list.length === 0) return null;

    if (opts.scope === 'surah' && opts.surahNumber) {
      const surah = list.find(s => Number(s.number) === Number(opts.surahNumber));
      if (!surah || !Array.isArray(surah.ayahs) || surah.ayahs.length === 0) return null;
      const total = surah.ayahs.length;
      const from = Math.max(1, Math.min(total, Number(opts.fromAyah || 1)));
      const to = Math.max(from, Math.min(total, Number(opts.toAyah || total)));
      const slice = surah.ayahs.slice(from - 1, to);

      const stripLeadingBasmala = (surahNum, ayahNum, text) => {
        if (surahNum === 1 || surahNum === 9 || ayahNum !== 1) return text;
        const parts = String(text || '').trim().split(/\s+/);
        if (parts.length > 4) {
          const firstFour = parts.slice(0, 4).map(normalizeArabicQuran).join(' ');
          if (firstFour === 'بسم الله الرحمن الرحيم') {
            return parts.slice(4).join(' ');
          }
        }
        return text;
      };

      return {
        surahNumber: surah.number,
        surahName: surah.name,
        startIndex: from - 1,
        fromAyah: from,
        toAyah: to,
        totalAyahsInSurah: total,
        ayahs: slice.map(a => ({
          numberInSurah: a.numberInSurah,
          text: stripLeadingBasmala(surah.number, a.numberInSurah, a.text)
        }))
      };
    }

    return pickRandomChallenge(list, opts);
  }


  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  /**
   * Word-by-word alignment using LCS + Levenshtein threshold:
   * - Short words (len <= 4): exact normalized match required for 'confirmed'
   * - Long words (len >= 5): Levenshtein <= 1 for 'confirmed', <= 2 for 'uncertain'
   * Never trusts browser speech confidence scores.
   */
  function alignSpokenToTarget(targetWords, spokenText) {
    const target = Array.isArray(targetWords) ? targetWords : [];
    const spoken = tokenizeWords(spokenText);
    const T = target.length;
    const S = spoken.length;

    const classifyPair = (tw, sw) => {
      if (!tw || !sw) return null;
      if (tw === sw) return 'confirmed';
      const dist = levenshtein(tw, sw);
      if (tw.length >= 5 && dist <= 1) return 'confirmed';
      if (tw.length >= 4 && dist <= 2) return 'uncertain';
      if (tw.length >= 3 && sw.length >= 3 && (tw.includes(sw) || sw.includes(tw))) return 'uncertain';
      return null;
    };

    // LCS DP table on matches (confirmed or uncertain)
    const dp = Array.from({ length: T + 1 }, () => new Array(S + 1).fill(0));
    for (let i = T - 1; i >= 0; i--) {
      for (let j = S - 1; j >= 0; j--) {
        const cls = classifyPair(target[i].norm, spoken[j].norm);
        if (cls) {
          dp[i][j] = (cls === 'confirmed' ? 2 : 1) + dp[i + 1][j + 1];
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    const statuses = new Array(T).fill('missing');
    let i = 0, j = 0;
    while (i < T && j < S) {
      const cls = classifyPair(target[i].norm, spoken[j].norm);
      if (cls && dp[i][j] === (cls === 'confirmed' ? 2 : 1) + dp[i + 1][j + 1]) {
        statuses[i] = cls;
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }

    let confirmedCount = 0;
    let uncertainCount = 0;
    let missingCount = 0;
    let criticalMissing = 0;
    statuses.forEach((st, idx) => {
      if (st === 'confirmed') confirmedCount++;
      else if (st === 'uncertain') uncertainCount++;
      else {
        missingCount++;
        if (target[idx].norm.length >= 3) criticalMissing++;
      }
    });

    const pct = T > 0 ? Math.round((confirmedCount / T) * 100) : 0;
    const passed = T > 0 && pct >= 80 && criticalMissing === 0;

    return {
      statuses,
      confirmedCount,
      uncertainCount,
      missingCount,
      criticalMissing,
      totalWords: T,
      pct,
      passed
    };
  }

  return {
    normalizeArabicQuran,
    tokenizeWords,
    pickRandomChallenge,
    buildCustomChallenge,
    evaluateSpokenTranscript,
    alignSpokenToTarget,
    buildSilentQuizQuestion,
    buildWordStepQuiz
  };
}));
