/**
 * Bedaya Pure Daily Wird, Khatma & Surah Heart Achievement Engine
 * Zero DOM dependencies — tested in Node.js & Browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BedayaWirdEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TOTAL_PAGES = 604;
  const TOTAL_JUZ = 30;
  const TOTAL_AYAHS = 6236;

  function getTargetAyahsEquivalent(goalType, goalAmount) {
    const amt = Math.max(1, Number(goalAmount || 1));
    if (goalType === 'ayahs') return amt;
    if (goalType === 'pages') return Math.round(amt * (TOTAL_AYAHS / TOTAL_PAGES)); // ~10.3 ayahs/page
    if (goalType === 'juz') return Math.round(amt * (TOTAL_AYAHS / TOTAL_JUZ));     // ~208 ayahs/juz
    return amt;
  }

  function getDailyWirdSummary(wirdState, dateKey) {
    const w = wirdState || {};
    const goalType = w.goalType || 'pages';
    const goalAmount = Math.max(1, Number(w.goalAmount || 4));
    const day = (w.daily && w.daily[dateKey]) ? w.daily[dateKey] : { ayahs: 0, pages: 0 };

    const readVal = goalType === 'ayahs'
      ? Number(day.ayahs || 0)
      : goalType === 'juz'
        ? Number((Number(day.pages || 0) / 20).toFixed(2))
        : Number(day.pages || 0);

    const remaining = Math.max(0, Number((goalAmount - readVal).toFixed(2)));
    const pct = Math.min(100, Math.round((readVal / goalAmount) * 100));

    return {
      dateKey,
      goalType,
      goalAmount,
      readVal,
      remaining,
      pct,
      completed: readVal >= goalAmount
    };
  }

  function getWeeklyWirdHistory(wirdState, dateKeys) {
    return (dateKeys || []).map(dk => getDailyWirdSummary(wirdState, dk));
  }

  function createKhatma(title, startPage = 1) {
    const safeStart = Math.min(TOTAL_PAGES, Math.max(1, Number(startPage || 1)));
    return {
      id: 'khatma_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      title: String(title || 'ختمة جديدة').trim(),
      pagesRead: safeStart - 1,
      ayahsRead: 0,
      completed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  function advanceKhatma(khatma, pagesDelta) {
    if (!khatma) return null;
    const nextPages = Math.min(TOTAL_PAGES, Math.max(0, Number(khatma.pagesRead || 0) + Math.max(0, Number(pagesDelta || 0))));
    const completed = nextPages >= TOTAL_PAGES || Boolean(khatma.completed);
    return {
      ...khatma,
      pagesRead: nextPages,
      completed,
      updatedAt: new Date().toISOString()
    };
  }

  function getKhatmaProgress(khatma) {
    const read = Math.min(TOTAL_PAGES, Math.max(0, Number(khatma?.pagesRead || 0)));
    return {
      pagesRead: read,
      remainingPages: Math.max(0, TOTAL_PAGES - read),
      pct: Math.min(100, Math.round((read / TOTAL_PAGES) * 100)),
      completed: Boolean(khatma?.completed || read >= TOTAL_PAGES)
    };
  }

  function markSurahCompleted(quranState, surahNumber) {
    const q = quranState ? JSON.parse(JSON.stringify(quranState)) : {};
    if (!q.completedSurahs) q.completedSurahs = {};
    const key = String(surahNumber);
    const prev = q.completedSurahs[key];
    const now = new Date().toISOString();
    q.completedSurahs[key] = {
      completed: true,
      count: prev ? Number(prev.count || 1) + 1 : 1,
      firstAt: prev?.firstAt || now,
      lastAt: now
    };
    return q;
  }

  function isSurahCompleted(quranState, surahNumber) {
    return Boolean(quranState?.completedSurahs?.[String(surahNumber)]?.completed);
  }

  function resetQuranProgress(quranState, confirmed) {
    if (confirmed !== true) {
      throw new Error('يجب تأكيد إعادة الضبط صراحةً قبل مسح التقدم.');
    }
    return {
      completedSurahs: {},
      bookmarks: [],
      lastRead: null,
      resetAt: new Date().toISOString()
    };
  }


  const KHATMA_PLANS = {
    easy: {
      id: 'easy',
      label: 'خطة هادئة (سهل)',
      pagesPerDay: 4,
      description: '4 صفحات يومياً (صفحة بعد كل صلاة تقريباً)'
    },
    medium: {
      id: 'medium',
      label: 'خطة شهرية (متوسط)',
      pagesPerDay: 20,
      description: '20 صفحة يومياً (جزء واحد — ختمة في 30 يوماً)'
    },
    hard: {
      id: 'hard',
      label: 'خطة مكثفة (صعب)',
      pagesPerDay: 40,
      description: '40 صفحة يومياً (جزآن — ختمة في 15 يوماً)'
    }
  };

  function getKhatmaPlanProjection(khatma, planId, baseDate) {
    const plan = KHATMA_PLANS[planId] || KHATMA_PLANS.easy;
    const prog = getKhatmaProgress(khatma);
    const daysLeft = prog.completed
      ? 0
      : Math.ceil(prog.remainingPages / plan.pagesPerDay);

    const ref = baseDate ? new Date(baseDate.getTime()) : new Date();
    ref.setDate(ref.getDate() + daysLeft);
    const y = ref.getFullYear();
    const m = String(ref.getMonth() + 1).padStart(2, '0');
    const d = String(ref.getDate()).padStart(2, '0');

    return {
      plan,
      remainingPages: prog.remainingPages,
      estimatedDaysLeft: daysLeft,
      estimatedFinishDateKey: `${y}-${m}-${d}`
    };
  }

  return {
    TOTAL_PAGES,
    TOTAL_JUZ,
    TOTAL_AYAHS,
    getTargetAyahsEquivalent,
    getDailyWirdSummary,
    getWeeklyWirdHistory,
    createKhatma,
    advanceKhatma,
    getKhatmaProgress,
    markSurahCompleted,
    isSurahCompleted,
    resetQuranProgress,
    KHATMA_PLANS,
    getKhatmaPlanProjection
  };
}));
