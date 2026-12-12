/**
 * Bedaya Single Source of Truth — Pure Analytics & Message Engine
 * Zero DOM dependencies — tested in Node.js & Browser.
 *
 * MATHEMATICAL DEFINITIONS:
 * - Local Day Key: YYYY-MM-DD in target timeZone (default 'Africa/Cairo', DST-aware).
 * - Start Day (startDayKey): Earliest YYYY-MM-DD in records.days with at least one logged entry.
 *   Days strictly before startDayKey are excluded from all rates, streaks, and charts.
 * - Expected Prayers(day):
 *     * Past day (day < today): 5
 *     * Current day (day == today): count of prayers whose scheduled time <= nowMins
 *       UNION prayers already logged on today (status != 'none').
 *     * Future day (day > today): 0
 * - Day Ratio: round(done / expected * 100) if expected > 0, else null.
 *   Current day is marked isPartial = (nowMins < ishaTime) and never breaks a streak.
 * - Overall Compliance(N): sum(done) / sum(expected) over [max(today-(N-1), startDayKey) .. today]
 *   counting only days where expected > 0 and (day has any logged input OR day < today).
 * - Committed Day: done == 5 (all 5 prayers performed on_time or late).
 * - Current Streak: consecutive committed days ending at today (if today done == 5)
 *   or ending at yesterday (if today is partial / not yet 5/5).
 * - Best Streak: maximum consecutive committed days in [startDayKey .. today].
 * - Adhkar Completed: number of adhkar items where count >= target (not raw clicks).
 * - Weakest Prayer: flagged ONLY if loggedDays >= 7 AND (maxPrayerPct - minPrayerPct) >= 15.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BedayaAnalyticsEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_TZ = 'Africa/Cairo';
  const PRAYERS = [
    { id: 'fajr', name: 'الفجر' },
    { id: 'dhuhr', name: 'الظهر' },
    { id: 'asr', name: 'العصر' },
    { id: 'maghrib', name: 'المغرب' },
    { id: 'isha', name: 'العشاء' }
  ];

  // Default fallback minutes if prayerTimesByDay is not provided
  const DEFAULT_TIMINGS = { fajr: 300, dhuhr: 720, asr: 900, maghrib: 1050, isha: 1130 };

  function toLocalDayKey(dateInput, timeZone) {
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    const tz = timeZone || DEFAULT_TZ;
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(dt);
      const map = {};
      parts.forEach(p => { map[p.type] = p.value; });
      if (map.year && map.month && map.day) {
        return `${map.year}-${map.month}-${map.day}`;
      }
    } catch (_) {}
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getLocalMinutesOfDay(dateInput, timeZone) {
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    const tz = timeZone || DEFAULT_TZ;
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(dt);
      const map = {};
      parts.forEach(p => { map[p.type] = p.value; });
      const h = Number(map.hour) % 24;
      const m = Number(map.minute);
      if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
    } catch (_) {}
    return dt.getHours() * 60 + dt.getMinutes();
  }

  function parseDayKey(dayKey) {
    const [y, m, d] = String(dayKey).split('-').map(Number);
    return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  }

  function shiftDayKey(dayKey, deltaDays) {
    const dt = parseDayKey(dayKey);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function listDayKeysBetween(startKey, endKey) {
    const keys = [];
    if (!startKey || !endKey || startKey > endKey) return keys;
    let cur = startKey;
    let guard = 0;
    while (cur <= endKey && guard < 1000) {
      keys.push(cur);
      cur = shiftDayKey(cur, 1);
      guard++;
    }
    return keys;
  }

  function dayHasAnyRecord(dayRec) {
    if (!dayRec || typeof dayRec !== 'object') return false;
    if (dayRec.prayers) {
      for (const p of PRAYERS) {
        const st = dayRec.prayers[p.id]?.status;
        if (st && st !== 'none') return true;
      }
    }
    if (dayRec.habitLogs && Object.keys(dayRec.habitLogs).length > 0) return true;
    if (dayRec.selfDevDone && Object.values(dayRec.selfDevDone).some(Boolean)) return true;
    return false;
  }

  function dayHasPrayerLog(dayRec) {
    if (!dayRec || !dayRec.prayers) return false;
    return PRAYERS.some(p => {
      const st = dayRec.prayers[p.id]?.status;
      return st && st !== 'none';
    });
  }

  function countAdhkarCompleted(records) {
    const counts = records?.adhkarCounts || {};
    const targets = records?.adhkarTargets || {};
    let completed = 0;
    let rawClicks = 0;
    for (const [id, val] of Object.entries(counts)) {
      const num = Number(val || 0);
      rawClicks += num;
      const target = Number(targets[id] || 1);
      if (num >= target && num > 0) completed++;
    }
    return { completed, rawClicks };
  }

  function computeAnalytics(records, nowInput, timeZone) {
    const state = records || {};
    const now = nowInput instanceof Date ? nowInput : new Date(nowInput || Date.now());
    const tz = timeZone || DEFAULT_TZ;
    const todayKey = toLocalDayKey(now, tz);
    const nowMins = getLocalMinutesOfDay(now, tz);
    const windowDays = Math.max(1, Number(state.windowDays || 30));
    const daysMap = state.days || {};

    // Find startDayKey = earliest day with any record
    const allKeys = Object.keys(daysMap).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    let startDayKey = null;
    for (const k of allKeys) {
      if (k <= todayKey && (dayHasAnyRecord(daysMap[k]) || Boolean(state.wird?.daily?.[k]?.pages))) {
        startDayKey = k;
        break;
      }
    }

    const timingsForToday = state.prayerTimesToday || DEFAULT_TIMINGS;
    const getDayEval = (dayKey) => {
      const rec = daysMap[dayKey];
      const hasPrayerInput = dayHasPrayerLog(rec);
      let done = 0;
      let onTime = 0;
      let expected = 0;

      if (dayKey < todayKey) {
        expected = hasPrayerInput ? 5 : 0; // Unlogged past days do not count as 0/5 failure unless logged
        if (rec?.prayers) {
          PRAYERS.forEach(p => {
            const st = rec.prayers[p.id]?.status || 'none';
            if (st === 'on_time') { done++; onTime++; }
            else if (st === 'late') { done++; }
          });
        }
      } else if (dayKey === todayKey) {
        PRAYERS.forEach(p => {
          const st = rec?.prayers?.[p.id]?.status || 'none';
          const pTime = Number(timingsForToday[p.id] ?? DEFAULT_TIMINGS[p.id]);
          const entered = nowMins >= pTime;
          if (st === 'on_time') { done++; onTime++; }
          else if (st === 'late') { done++; }
          if (entered || st !== 'none') expected++;
        });
      }

      const isPartial = dayKey === todayKey && nowMins < Number(timingsForToday.isha ?? DEFAULT_TIMINGS.isha);
      const status = !hasPrayerInput && dayKey < todayKey
        ? 'unlogged'
        : (expected === 0 ? 'not_started' : 'logged');

      const pct = expected > 0 && (hasPrayerInput || dayKey === todayKey)
        ? Math.round((done / expected) * 100)
        : null;

      return { dayKey, done, onTime, expected, pct, hasPrayerInput, isPartial, status };
    };

    const windowStartRaw = shiftDayKey(todayKey, -(windowDays - 1));
    const effectiveStart = startDayKey ? (startDayKey > windowStartRaw ? startDayKey : windowStartRaw) : null;
    const activeWindowKeys = effectiveStart ? listDayKeysBetween(effectiveStart, todayKey) : [];

    // Full 30-day timeline for chart (from today-29 .. today, marking pre-start & unlogged as null)
    const chartStart = shiftDayKey(todayKey, -29);
    const chartKeys = listDayKeysBetween(chartStart, todayKey);
    const chartSeries = chartKeys.map(k => {
      if (!startDayKey || k < startDayKey) {
        return { dayKey: k, pct: null, done: null, expected: 0, status: 'before_start', isToday: k === todayKey };
      }
      const ev = getDayEval(k);
      return {
        dayKey: k,
        pct: ev.pct,
        done: ev.hasPrayerInput || k === todayKey ? ev.done : null,
        expected: ev.expected,
        status: ev.status,
        isToday: k === todayKey,
        isPartial: ev.isPartial
      };
    });

    const perPrayer = {};
    PRAYERS.forEach(p => { perPrayer[p.id] = { id: p.id, name: p.name, done: 0, onTime: 0, expected: 0, pct: 0 }; });
    const reasonCounts = {};

    let totalDone = 0;
    let totalExpected = 0;
    let loggedDays = 0;

    activeWindowKeys.forEach(k => {
      const ev = getDayEval(k);
      const rec = daysMap[k];
      if (ev.hasPrayerInput) loggedDays++;

      if (ev.hasPrayerInput || (k === todayKey && ev.expected > 0)) {
        totalDone += ev.done;
        totalExpected += ev.expected;

        PRAYERS.forEach(p => {
          const entry = rec?.prayers?.[p.id];
          const st = entry?.status || 'none';
          const pTime = Number(timingsForToday[p.id] ?? DEFAULT_TIMINGS[p.id]);
          const isExp = k < todayKey ? ev.hasPrayerInput : (nowMins >= pTime || st !== 'none');
          if (isExp) perPrayer[p.id].expected++;
          if (st === 'on_time') { perPrayer[p.id].done++; perPrayer[p.id].onTime++; }
          else if (st === 'late') { perPrayer[p.id].done++; }
          if ((st === 'missed' || st === 'late') && entry?.reason) {
            reasonCounts[entry.reason] = (reasonCounts[entry.reason] || 0) + 1;
          }
        });
      }
    });

    PRAYERS.forEach(p => {
      const info = perPrayer[p.id];
      info.pct = info.expected > 0 ? Math.round((info.done / info.expected) * 100) : 0;
    });

    const overallPct = totalExpected > 0 ? Math.round((totalDone / totalExpected) * 100) : 0;

    // Streaks across full history [startDayKey .. todayKey]
    let bestStreak = 0;
    let running = 0;
    const allHistoryKeys = startDayKey ? listDayKeysBetween(startDayKey, todayKey) : [];
    allHistoryKeys.forEach(k => {
      const ev = getDayEval(k);
      if (ev.done === 5) {
        running++;
        if (running > bestStreak) bestStreak = running;
      } else if (k !== todayKey || !ev.isPartial) {
        // Past unlogged/incomplete day resets streak; partial today does not break yesterday's streak
        running = 0;
      }
    });
    const todayEval = getDayEval(todayKey);
    let currentStreak = 0;
    if (startDayKey) {
      const checkKeys = allHistoryKeys.slice().reverse();
      for (const k of checkKeys) {
        const ev = getDayEval(k);
        if (k === todayKey && ev.isPartial && ev.done < 5) {
          continue; // Partial today doesn't break streak
        }
        if (ev.done === 5) currentStreak++;
        else break;
      }
    }

    // Trend delta: compare recent half vs previous half of activeWindowKeys (if both have logged data)
    let trendDelta = null;
    if (activeWindowKeys.length >= 4) {
      const mid = Math.floor(activeWindowKeys.length / 2);
      const prevKeys = activeWindowKeys.slice(0, mid);
      const currKeys = activeWindowKeys.slice(mid);
      const calcSub = (keys) => {
        let d = 0, e = 0, hasLog = false;
        keys.forEach(k => {
          const ev = getDayEval(k);
          if (ev.hasPrayerInput) { hasLog = true; d += ev.done; e += ev.expected; }
        });
        return hasLog && e > 0 ? Math.round((d / e) * 100) : null;
      };
      const prevPct = calcSub(prevKeys);
      const currPct = calcSub(currKeys);
      if (prevPct !== null && currPct !== null) {
        trendDelta = currPct - prevPct;
      }
    }

    // Weakest prayer: ONLY if loggedDays >= 7 AND spread >= 15 points
    let weakest = null;
    if (loggedDays >= 7) {
      const ranked = PRAYERS.map(p => perPrayer[p.id]).filter(x => x.expected > 0).sort((a, b) => a.pct - b.pct);
      if (ranked.length >= 2) {
        const minP = ranked[0];
        const maxP = ranked[ranked.length - 1];
        if (maxP.pct - minP.pct >= 15) {
          weakest = { id: minP.id, name: minP.name, pct: minP.pct, done: minP.done, expected: minP.expected };
        }
      }
    }

    let topReason = null;
    Object.entries(reasonCounts).forEach(([reason, count]) => {
      if (!topReason || count > topReason.count) topReason = { reason, count };
    });

    const adhkarStats = countAdhkarCompleted(state);
    const wirdPagesToday = Number(state.wird?.daily?.[todayKey]?.pages || 0);
    const tasbihTotal = Number(state.tasbih?.lifetimeTotal || 0);

    // Smart phase (based on last 14 days logged)
    let days2 = 0, days4 = 0, days5 = 0;
    listDayKeysBetween(shiftDayKey(todayKey, -13), todayKey).forEach(k => {
      if (!startDayKey || k < startDayKey) return;
      const ev = getDayEval(k);
      if (ev.done >= 2) days2++;
      if (ev.done >= 4) days4++;
      if (ev.done === 5) days5++;
    });
    let smartPhase = 1;
    if (days5 >= 7) smartPhase = 4;
    else if (days4 >= 5) smartPhase = 3;
    else if (days2 >= 3) smartPhase = 2;

    return {
      todayKey,
      startDayKey,
      windowDays,
      loggedDays,
      totalDone,
      totalExpected,
      overallPct,
      today: todayEval,
      currentStreak,
      bestStreak,
      trendDelta,
      perPrayer,
      weakest,
      topReason,
      adhkarCompleted: adhkarStats.completed,
      adhkarRawClicks: adhkarStats.rawClicks,
      tasbihTotal,
      wirdPagesToday,
      smartPhase,
      chartSeries
    };
  }

  function hashDaySeed(dayKey) {
    let h = 0;
    const s = String(dayKey || '2026-01-01');
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
  }

  function getMessage(analytics) {
    const a = analytics || {};
    const seed = hashDaySeed(a.todayKey);
    const pct = Number(a.overallPct || 0);
    const loggedDays = Number(a.loggedDays || 0);

    let level = 'welcome';
    if (loggedDays < 3) level = 'welcome';
    else if (pct >= 100) level = 'perfect';
    else if (pct >= 90) level = 'high';
    else if (pct >= 70) level = 'good';
    else if (pct >= 40) level = 'progress';
    else level = 'encourage';

    const templates = {
      welcome: [
        { title: '🌱 بداية جديدة ومباركة', body: 'لسه في أول الطريق؛ سجّل صلواتك يوم بيوم عشان نقدر نطلعلك قراءة دقيقة لالتزامك ونبني عادة ثابتة.' },
        { title: '✨ خطوة أولى جميلة', body: 'أهم حاجة في البداية الاستمرارية البسيطة من غير ضغط. سجّل اللي صليته النهارده وخلي السلسلة تبدأ.' },
        { title: '🕌 أهلاً بك في رحلة الثبات', body: 'مع أول 3 أيام تسجيل، هتشوف تحليل أوضح لأوقاتك وأكتر صلاة محتاجة تركيزك.' },
        { title: '🌿 على مهلك وبانتظام', body: 'متحملش نفسك فوق طاقتها من أول يوم؛ صلاة في وقتها النهارده أحسن من خطط كبيرة من غير تنفيذ.' },
        { title: '🤍 نية صادقة وبداية هادية', body: 'استعن بالله وسجّل صلواتك أول بأول، وكل يوم جديد هو فرصة تقرب أكتر.' }
      ],
      encourage: [
        { title: '🌅 فرصة تبدأ صفحة نضيفة', body: 'المهم دلوقتي نبدأ من الصلاة الجاية ونسيب اللي فات. خطوة صغيرة ثابتة كل يوم هتغيّر النسبة دي تماماً.' },
        { title: '🤝 واحدة واحدة هتوصل', body: 'مفيش حد بيتغيّر في يوم وليلة؛ ركّز النهارده على صلاة أو اتنين في وقتهم وربنا هيعينك على الباقي.' },
        { title: '🌱 ابدأ من جديد بهدوء', body: 'البداية الصعبة طبيعية في الأول. جدد نيتك وقوم اتوضأ للصلاة الجاية، وكل فرض بتصليه بيفرق في ميزانك.' },
        { title: '💡 ركّز على الخطوة الجاية', body: 'بدل ما تبص للرقم اللي فات، اسأل نفسك: إيه الصلاة اللي جاية دلوقتي؟ التزم بيها لوحدها وهتلاقي الدنيا بتتفتح.' },
        { title: '🕊️ الطريق لسه مفتوح', body: 'ربنا بيحب المداومة ولو على قليل. ابدأ النهارده بركعتين بخشوع وحافظ على الفرض القادم.' }
      ],
      progress: [
        { title: '🌿 ماشي في الطريق الصح', body: 'في مجهود واضح وده أساس كويس نبني عليه. زوّد تركيزك شوية على الصلاة اللي بتفوتك في الزحمة.' },
        { title: '⚡ تقدم كويس ومستمر', body: 'إنت عدّيت مرحلة البداية وبقيت بتسجل بانتظام. خطوة زيادة في التوقيت هتفرق معاك جداً.' },
        { title: '🧭 قربت من منطقة الأمان', body: 'النسبة دي معناها إنك بتحاول بجد؛ حافظ على الوضوء بدري قبل الأذان عشان ترفع التزامك بسهولة.' },
        { title: '🌤️ استمر وحسّن خطوة بخطوة', body: 'أداء متوازن، ولو ربطت كل صلاة بمنبه قبلها بـ 10 دقايق هتوصل لـ 70% بسرعة.' },
        { title: '✨ ثابت وبتتحسن', body: 'الاستمرار في التسجيل نفسه نجاح. كمّل بنفس الهدوء وحاول متأخرش الفرض عن أول وقته.' }
      ],
      good: [
        { title: '🌟 التزام جميل ومُقدّر', body: 'مستوى ممتاز جداً! حافظ على الثبات ده وخلي عينك على الصلوات اللي وقتها ضيق في يومك.' },
        { title: '💚 أداء يطمن القلب', body: 'ربنا يبارك في وقتك؛ وصلت لمستوى التزام قوي، وخطوة بسيطة تفصلك عن القمة.' },
        { title: '🛡️ ثبات واضح في يومك', body: 'المجهود باين في سجلّك. حافظ على أذكار بعد الصلاة عشان تفضل الروح عالية.' },
        { title: '🌿 قريب جداً من التميز', body: 'التزامك فوق المتوسط بمراحل؛ ركّز بس على التفاصيل الصغيرة وهتعدّي 90%.' },
        { title: '👏 عاش يا بطل، حافظ عليه', body: 'الالتزام ده نعمة كبيرة، اشكر ربنا عليها بالمحافظة على السنن والورد اليومي.' }
      ],
      high: [
        { title: '🔥 إيجابية عالية وثبات رائع', body: 'ما شاء الله! التزامك فوق الـ 90% وده دليل على إن الصلاة بقت أولوية حقيقية في يومك.' },
        { title: '🏅 مستوى ممتاز ومُلهم', body: 'فاضل خطوة صغيرة جداً وتقفل الـ 100%. ربنا يثبت قلبك ويزيدك قرباً.' },
        { title: '💎 ثبات يفتح النفس', body: 'أداء عالي جداً! حافظ على الخشوع في الصلاة مش بس الأداء، وزوّد من أذكار الصباح والمساء.' },
        { title: '🌙 قريب من الكمال اليومي', body: 'مجهود مشرف والتزام عالي في أغلب الأيام. استمر بنفس الهمة!' },
        { title: '✨ ربنا يتقبل ويثبتك', body: 'نسبة تفرّح! خلي بالك من أي مشتت قبل وقت الصلاة عشان تكمل السلسلة على خير.' }
      ],
      perfect: [
        { title: '🏆 ما شاء الله! التزام 100%', body: 'الحمد لله، أتممت كل الصلوات المتوقعة بالكامل! ربنا يتقبل منك ويثبتك على الطاعة.' },
        { title: '🌟 إنجاز كامل يستاهل الشكر', body: 'أداء مثالي 100%! اشكر ربنا على التوفيق ده وحافظ على وردك وأذكارك لتدوم البركة.' },
        { title: '💎 قمة الالتزام والثبات', body: 'ما شاء الله تبارك الله — يومك كله في طاعة. استمر على النهج ده وادعي بالثبات.' },
        { title: '🕌 أتممت الفروض بالكامل', body: 'تهنئة من القلب على الـ 100%! ده توفيق من ربنا ثم جديتك؛ حافظ على الخشوع والسنن.' },
        { title: '🤍 تقبّل الله طاعتك', body: 'الالتزام الكامل بيدي راحة نفسية للقلب كله. ربنا يديم عليك النعمة دي دايماً.' }
      ]
    };

    const pool = templates[level];
    const picked = pool[seed % pool.length];

    // Dynamic contextual modifiers (only when conditions are met)
    const extras = [];
    if (a.trendDelta !== null && a.trendDelta !== undefined) {
      if (a.trendDelta >= 5) extras.push(`📈 مستواك اتحسن بمقدار +${a.trendDelta}% عن الفترة اللي فاتت.`);
      else if (a.trendDelta <= -5 && level !== 'perfect') extras.push(`📉 الالتزام نزل ${Math.abs(a.trendDelta)}% عن الفترة السابقة — تقدر ترجّعه بسرعة.`);
    }
    if (a.currentStreak >= 3) {
      extras.push(`🔥 عندك سلسلة التزام متواصلة لمدة ${a.currentStreak} يوم.`);
    }
    if (a.today && a.today.isPartial) {
      if (a.today.expected === 0) extras.push('🕒 اليوم لسه في بدايته ولم يدخل وقت صلوات بعد.');
      else extras.push(`⏳ اليوم جاري (${a.today.done} من ${a.today.expected} صلاة دخل وقتها).`);
    }
    if (a.weakest && level !== 'perfect') {
      extras.push(`🎯 أكثر صلاة تحتاج تركيزك: ${a.weakest.name} (${a.weakest.pct}%).`);
    }

    return {
      level,
      tone: level === 'perfect' || level === 'high' || level === 'good' ? 'emerald' : 'calm',
      title: picked.title,
      body: picked.body,
      extras
    };
  }

  function isolateBidi(text) {
    return `<bdi dir="ltr" style="unicode-bidi:isolate">${String(text)}</bdi>`;
  }

  return {
    PRAYERS,
    toLocalDayKey,
    getLocalMinutesOfDay,
    shiftDayKey,
    computeAnalytics,
    getMessage,
    isolateBidi
  };
}));
