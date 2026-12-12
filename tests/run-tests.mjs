import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const merge = require('../js/core/merge-engine.js');
const quranVal = require('../js/core/quran-validator.js');
const prayerAlerts = require('../js/core/prayer-alerts.js');
const WirdEngine = require('../js/core/wird-engine.js');
const RecitationEngine = require('../js/core/recitation-engine.js');

test('Idempotent op prevents duplicate counting on retry/refresh', () => {
  let state = { adhkarProgress: {}, adhkarTotalReads: 0, appliedOpIds: [] };
  const op = {
    opId: 'op-1001',
    type: 'ADHKAR_INCREMENT',
    payload: { date: '2026-12-06', category: 'morning', id: 'kursi', delta: 1, target: 3 }
  };
  state = merge.applyIdempotentOp(state, op);
  state = merge.applyIdempotentOp(state, op); // duplicate retry
  state = merge.applyIdempotentOp(state, op); // triplicate retry
  assert.equal(state.adhkarProgress['2026-12-06'].morning.kursi, 1);
  assert.equal(state.adhkarTotalReads, 1);
});

test('Two devices offline progress merges without losing either device', () => {
  const phoneOfflineOps = [
    { opId: 'phone-1', type: 'ADHKAR_INCREMENT', payload: { date: '2026-12-06', category: 'morning', id: 'tasbih', delta: 5, target: 33 } },
    { opId: 'phone-2', type: 'WIRD_PROGRESS', payload: { date: '2026-12-06', ayahsDelta: 10, pagesDelta: 2 } }
  ];
  const laptopCloudState = {
    adhkarProgress: { '2026-12-06': { morning: { tasbih: 3, ikhlas: 3 } } },
    adhkarTotalReads: 6,
    wird: { daily: { '2026-12-06': { ayahs: 15, pages: 3, updatedAt: '2026-12-06T10:00:00Z' } }, khatmas: [] },
    quran: { completedSurahs: { '1': { completed: true, count: 1, firstAt: '2026-12-05T10:00:00Z' } }, bookmarks: [] }
  };

  let merged = merge.mergeFullState({}, laptopCloudState, phoneOfflineOps);
  assert.equal(merged.adhkarProgress['2026-12-06'].morning.ikhlas, 3);
  assert.equal(merged.adhkarProgress['2026-12-06'].morning.tasbih, 8); // 3 + 5
  assert.equal(merged.wird.daily['2026-12-06'].pages, 5); // 3 + 2
  assert.equal(merged.quran.completedSurahs['1'].completed, true);
});

test('Old device sync never erases Surah hearts or Khatmas', () => {
  const oldDeviceState = {
    settingsUpdatedAt: Date.parse('2026-12-01T00:00:00Z'),
    settings: { theme: 'parchment' },
    quran: { completedSurahs: {}, bookmarks: [] },
    wird: { daily: {}, khatmas: [] }
  };
  const newerCloudState = {
    settingsUpdatedAt: Date.parse('2026-12-06T00:00:00Z'),
    settings: { theme: 'emerald' },
    quran: {
      completedSurahs: {
        '18': { completed: true, count: 2, firstAt: '2026-12-04T08:00:00Z', lastAt: '2026-12-06T08:00:00Z' }
      },
      bookmarks: [{ surah: 18, ayah: 10, createdAt: '2026-12-06T08:00:00Z' }]
    },
    wird: {
      daily: { '2026-12-06': { ayahs: 20, pages: 4 } },
      khatmas: [{ id: 'k1', title: 'ختمة ديسمبر', pagesRead: 120, completed: false, updatedAt: '2026-12-06T09:00:00Z' }]
    }
  };

  const merged = merge.mergeFullState(oldDeviceState, newerCloudState, []);
  assert.equal(merged.settings.theme, 'emerald');
  assert.equal(merged.quran.completedSurahs['18'].completed, true);
  assert.equal(merged.quran.completedSurahs['18'].count, 2);
  assert.equal(merged.quran.bookmarks.length, 1);
  assert.equal(merged.wird.khatmas[0].pagesRead, 120);
});

test('Backup export, validation, tamper detection, and non-duplicating restore', () => {
  const original = {
    adhkarTotalReads: 42,
    tasbihLifetime: 330,
    adhkarProgress: { '2026-12-06': { morning: { kursi: 1 } } },
    quran: {
      completedSurahs: { '112': { completed: true, count: 3, firstAt: '2026-12-01T00:00:00Z' } },
      bookmarks: [{ surah: 2, ayah: 255, createdAt: '2026-12-02T00:00:00Z' }]
    },
    wird: { daily: { '2026-12-06': { ayahs: 10, pages: 2 } }, khatmas: [] }
  };

  const exported = merge.exportBackupPayload(original);
  assert.equal(merge.validateBackupPayload(exported).valid, true);

  // Tamper test
  const tampered = JSON.parse(JSON.stringify(exported));
  tampered.data.tasbihLifetime = 99999;
  assert.equal(merge.validateBackupPayload(tampered).valid, false);
  assert.throws(() => merge.importBackupSafe(original, tampered, 'merge'));

  // Safe restore/merge test (no duplicate bookmarks or lost surahs)
  const restored = merge.importBackupSafe(original, exported, 'merge');
  assert.equal(restored.tasbihLifetime, 330);
  assert.equal(restored.quran.bookmarks.length, 1);
  assert.equal(restored.quran.completedSurahs['112'].count, 3);
});

test('Queue deduplication removes duplicate opIds cleanly', () => {
  const deduped = merge.deduplicateQueue([
    { opId: 'a', type: 'TASBIH_INCREMENT' },
    { opId: 'a', type: 'TASBIH_INCREMENT' },
    { opId: 'b', type: 'TASBIH_INCREMENT' }
  ]);
  assert.equal(deduped.length, 2);
  assert.deepEqual(deduped.map(x => x.opId), ['a', 'b']);
});

test('Quran validator accepts valid 114-surah dataset and rejects corrupted ones', () => {
  const validSurahs = quranVal.EXPECTED_AYAH_COUNTS.map((count, idx) => ({
    number: idx + 1,
    ayahs: Array.from({ length: count }, (_, aIdx) => ({
      numberInSurah: aIdx + 1,
      text: 'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ'
    }))
  }));
  const ok = quranVal.validateFullQuran(validSurahs);
  assert.equal(ok.valid, true);
  assert.equal(ok.totalAyahs, 6236);

  // Corrupt one surah by removing 1 ayah
  const broken = JSON.parse(JSON.stringify(validSurahs));
  broken[1].ayahs.pop();
  const fail = quranVal.validateFullQuran(broken);
  assert.equal(fail.valid, false);
});

test('Prayer & Iqama window calculation works accurately', () => {
  const timings = { fajr: 304, dhuhr: 704, asr: 873, maghrib: 1012, isha: 1095 }; // Abu Kabir mins
  const snap = prayerAlerts.getPrayerStatusSnapshot(timings, 710, { dhuhr: 15 }); // 6 mins after Dhuhr
  assert.equal(snap.currentPrayer, 'dhuhr');
  assert.equal(snap.nextPrayer, 'asr');
  assert.ok(snap.activeIqama !== null);
  assert.equal(snap.activeIqama.prayerId, 'dhuhr');
  assert.equal(snap.activeIqama.remainingSeconds, 9 * 60);

  // After Isha wraps to next day Fajr
  const nightSnap = prayerAlerts.getPrayerStatusSnapshot(timings, 1380); // 23:00
  assert.equal(nightSnap.currentPrayer, 'isha');
  assert.equal(nightSnap.nextPrayer, 'fajr');
  assert.equal(nightSnap.activeIqama, null);
  assert.equal(nightSnap.remainingSeconds, (304 + 1440 - 1380) * 60);
});

const wirdEngine = require('../js/core/wird-engine.js');
const storageSync = require('../js/core/storage-sync.js');

function createMockDbAdapter() {
  const stores = { state: new Map(), sync_queue: new Map(), quran_cache: new Map(), meta: new Map() };
  return {
    async get(s, k) { return stores[s].get(k) ?? null; },
    async put(s, k, v) {
      if (s === 'sync_queue') stores[s].set(v.opId, v);
      else stores[s].set(k, v);
      return true;
    },
    async getAll(s) { return Array.from(stores[s].values()); },
    async deleteKey(s, k) { stores[s].delete(k); return true; }
  };
}

test('Wird engine calculates daily/weekly progress, Khatmas, and Surah hearts safely', () => {
  const w = { goalType: 'pages', goalAmount: 4, daily: { '2026-12-06': { ayahs: 20, pages: 2 } }, khatmas: [] };
  const summary = wirdEngine.getDailyWirdSummary(w, '2026-12-06');
  assert.equal(summary.readVal, 2);
  assert.equal(summary.remaining, 2);
  assert.equal(summary.pct, 50);
  assert.equal(summary.completed, false);

  let k = wirdEngine.createKhatma('ختمة شهر رجب', 1);
  k = wirdEngine.advanceKhatma(k, 604);
  assert.equal(wirdEngine.getKhatmaProgress(k).completed, true);

  let q = wirdEngine.markSurahCompleted({}, 36);
  assert.equal(wirdEngine.isSurahCompleted(q, 36), true);
  assert.throws(() => wirdEngine.resetQuranProgress(q, false));
  q = wirdEngine.resetQuranProgress(q, true);
  assert.equal(wirdEngine.isSurahCompleted(q, 36), false);
});

test('Offline queue persists locally, syncs on reconnect, and links anonymous user without data loss', async () => {
  let online = false;
  let remoteDbState = {
    adhkarProgress: { '2026-12-06': { morning: { ikhlas: 3 } } },
    quran: { completedSurahs: { '1': { completed: true, count: 1, firstAt: '2026-12-05T00:00:00Z' } }, bookmarks: [] }
  };
  const pushedOpIds = new Set();

  const mockCloud = {
    isConfigured: () => true,
    async signInAnonymously() { return { access_token: 'tok-anon', refresh_token: 'ref-1', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-uuid-1', is_anonymous: true } }; },
    async fetchUserState() { return { state_json: remoteDbState }; },
    async pushSyncOps(_tok, _uid, ops) {
      for (const o of ops) pushedOpIds.add(o.opId);
      return true;
    },
    async upsertUserState(_tok, _uid, stateJson) {
      remoteDbState = stateJson;
      return [stateJson];
    },
    async linkEmailPassword(_tok, email) { return { id: 'user-uuid-1', email, is_anonymous: false }; }
  };

  const db = createMockDbAdapter();
  const mgr = new storageSync.BedayaSyncManager({
    dbAdapter: db,
    cloudClient: mockCloud,
    isOnlineFn: () => online
  });

  await mgr.init();
  assert.equal(mgr.getStatusSnapshot().syncStatus, 'offline');

  // Record progress while offline
  await mgr.enqueueOp('ADHKAR_INCREMENT', { date: '2026-12-06', category: 'morning', id: 'kursi', delta: 1, target: 1 });
  assert.equal(mgr.getStatusSnapshot().pendingCount, 1);
  assert.equal(mgr.localState.adhkarProgress['2026-12-06'].morning.kursi, 1);

  // Simulate reconnect & sync
  online = true;
  const syncRes = await mgr.syncNow();
  assert.equal(syncRes.ok, true);
  assert.equal(mgr.getStatusSnapshot().syncStatus, 'synced');
  assert.equal(mgr.getStatusSnapshot().pendingCount, 0);
  assert.equal(pushedOpIds.size, 1);
  assert.equal(remoteDbState.adhkarProgress['2026-12-06'].morning.kursi, 1);
  assert.equal(remoteDbState.adhkarProgress['2026-12-06'].morning.ikhlas, 3);
  assert.equal(remoteDbState.quran.completedSurahs['1'].completed, true);

  // Link anonymous user to permanent email without losing userId or progress
  await mgr.linkAccount('ziyad@example.com', 'StrongPass123!');
  assert.equal(mgr.getStatusSnapshot().isAnonymous, false);
  assert.equal(mgr.getStatusSnapshot().userId, 'user-uuid-1');
  assert.equal(mgr.getStatusSnapshot().email, 'ziyad@example.com');
});

test('Tiered Khatma plans calculate accurate projections from easy to hard', () => {
  const khatma = WirdEngine.createKhatma('ختمة تجريبية', 1);
  const easy = WirdEngine.getKhatmaPlanProjection(khatma, 'easy', new Date(2026, 0, 1));
  const medium = WirdEngine.getKhatmaPlanProjection(khatma, 'medium', new Date(2026, 0, 1));
  const hard = WirdEngine.getKhatmaPlanProjection(khatma, 'hard', new Date(2026, 0, 1));
  assert.equal(easy.estimatedDaysLeft, 151);
  assert.equal(medium.estimatedDaysLeft, 31);
  assert.equal(hard.estimatedDaysLeft, 16);
});

test('Recitation engine normalizes Quranic Arabic, evaluates speech, and builds silent quiz', () => {
  assert.equal(
    RecitationEngine.normalizeArabicQuran('إِنَّ مَعَ الْعُسْرِ يُسْرًا'),
    'ان مع العسر يسرا'
  );
  const mockSurahs = [
    {
      number: 94,
      name: 'الشرح',
      ayahs: [
        { numberInSurah: 5, text: 'فَإِنَّ مَعَ الْعُسْرِ يُسْرًا' },
        { numberInSurah: 6, text: 'إِنَّ مَعَ الْعُسْرِ يُسْرًا' }
      ]
    },
    {
      number: 112,
      name: 'الإخلاص',
      ayahs: [
        { numberInSurah: 1, text: 'قُلْ هُوَ اللَّهُ أَحَدٌ' },
        { numberInSurah: 2, text: 'اللَّهُ الصَّمَدُ' }
      ]
    }
  ];
  const challenge = RecitationEngine.pickRandomChallenge(mockSurahs, { scope: 'juz_amma', ayahCount: 2 });
  const specific = RecitationEngine.pickRandomChallenge(mockSurahs, { scope: 'surah', surahNumber: 112, ayahCount: 2 });
  assert.equal(specific.surahNumber, 112);
  assert.ok(challenge && challenge.ayahs.length === 2);

  const words = RecitationEngine.tokenizeWords('فَإِنَّ مَعَ الْعُسْرِ يُسْرًا');
  const res = RecitationEngine.evaluateSpokenTranscript(words, 'فان مع العسر', 0);
  assert.equal(res.matchedCount, 3);
  assert.equal(res.completed, false);

  const quiz = RecitationEngine.buildSilentQuizQuestion(mockSurahs[0].ayahs[0], mockSurahs);
  assert.ok(quiz && quiz.options.length === 4 && quiz.options.includes('يُسْرًا'));
});

test('Recitation engine buildCustomChallenge returns full surah and exact ayah range', () => {
  const sampleSurahs = [
    {
      number: 95,
      name: 'سورة التين',
      ayahs: Array.from({ length: 8 }, (_, i) => ({
        numberInSurah: i + 1,
        text: i === 0 ? 'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ وَالتِّينِ وَالزَّيْتُونِ' : `آية رقم ${i + 1}`
      }))
    }
  ];
  const full = RecitationEngine.buildCustomChallenge(sampleSurahs, { scope: 'surah', surahNumber: 95, fromAyah: 1, toAyah: 8 });
  assert.equal(full.ayahs.length, 8);
  assert.equal(full.ayahs[0].numberInSurah, 1);
  assert.equal(full.ayahs[0].text, 'وَالتِّينِ وَالزَّيْتُونِ');
  assert.equal(full.ayahs[7].numberInSurah, 8);

  const partial = RecitationEngine.buildCustomChallenge(sampleSurahs, { scope: 'surah', surahNumber: 95, fromAyah: 3, toAyah: 6 });
  assert.equal(partial.ayahs.length, 4);
  assert.equal(partial.ayahs[0].numberInSurah, 3);
  assert.equal(partial.ayahs[3].numberInSurah, 6);
});

const fs = require('node:fs');
const path = require('node:path');
const analyticsEngine = require('../js/core/analytics-engine.js');

test('AnalyticsEngine: empty state returns 0%, no startDayKey, and welcome message', () => {
  const now = new Date('2026-12-12T12:00:00+02:00');
  const res = analyticsEngine.computeAnalytics({ days: {}, adhkarCounts: {}, tasbih: { lifetimeTotal: 0 } }, now, 'Africa/Cairo');
  assert.equal(res.startDayKey, null);
  assert.equal(res.overallPct, 0);
  assert.equal(res.loggedDays, 0);
  const msg = analyticsEngine.getMessage(res);
  assert.equal(msg.level, 'welcome');
});

test('AnalyticsEngine: partial today calculates against entered prayers only and preserves streak', () => {
  const now = new Date('2026-12-12T12:30:00+02:00'); // Only Fajr (300) and Dhuhr (720) entered
  const state = {
    prayerTimesToday: { fajr: 300, dhuhr: 720, asr: 900, maghrib: 1050, isha: 1130 },
    days: {
      '2026-12-11': {
        prayers: {
          fajr: { status: 'on_time' }, dhuhr: { status: 'on_time' }, asr: { status: 'on_time' },
          maghrib: { status: 'on_time' }, isha: { status: 'on_time' }
        }
      },
      '2026-12-12': {
        prayers: {
          fajr: { status: 'on_time' }, dhuhr: { status: 'on_time' }, asr: { status: 'none' },
          maghrib: { status: 'none' }, isha: { status: 'none' }
        }
      }
    }
  };
  const res = analyticsEngine.computeAnalytics(state, now, 'Africa/Cairo');
  assert.equal(res.today.expected, 2);
  assert.equal(res.today.done, 2);
  assert.equal(res.today.pct, 100);
  assert.equal(res.today.isPartial, true);
  assert.equal(res.overallPct, 100);
  assert.equal(res.currentStreak, 1); // Yesterday's 5/5 streak NOT broken by partial today
  const msg = analyticsEngine.getMessage(res);
  assert.equal(msg.level, 'welcome'); // loggedDays = 2 (< 3)
});

test('AnalyticsEngine: 100% over 3+ days gives perfect congratulatory message with zero blame', () => {
  const now = new Date('2026-12-12T20:00:00+02:00');
  const fullDay = {
    prayers: {
      fajr: { status: 'on_time' }, dhuhr: { status: 'on_time' }, asr: { status: 'on_time' },
      maghrib: { status: 'on_time' }, isha: { status: 'on_time' }
    }
  };
  const res = analyticsEngine.computeAnalytics({
    days: { '2026-12-10': fullDay, '2026-12-11': fullDay, '2026-12-12': fullDay }
  }, now, 'Africa/Cairo');
  assert.equal(res.overallPct, 100);
  assert.equal(res.currentStreak, 3);
  const msg = analyticsEngine.getMessage(res);
  assert.equal(msg.level, 'perfect');
  assert.equal(msg.tone, 'emerald');
});

test('AnalyticsEngine: weakest prayer requires >= 7 logged days and >= 15 pt gap', () => {
  const now = new Date('2026-12-12T20:00:00+02:00');
  const days = {};
  for (let i = 6; i <= 12; i++) {
    const k = `2026-12-${String(i).padStart(2, '0')}`;
    days[k] = {
      prayers: {
        fajr: { status: 'on_time' }, dhuhr: { status: 'on_time' },
        asr: { status: i <= 8 ? 'missed' : 'on_time' }, // 4/7 = 57% vs 100%
        maghrib: { status: 'on_time' }, isha: { status: 'on_time' }
      }
    };
  }
  const res = analyticsEngine.computeAnalytics({ days }, now, 'Africa/Cairo');
  assert.equal(res.loggedDays, 7);
  assert.ok(res.weakest !== null);
  assert.equal(res.weakest.id, 'asr');
});

test('AnalyticsEngine: Cairo local day key handles late-night & DST without UTC drift', () => {
  // 2026-12-12 23:30 Cairo (UTC+2) = 21:30 UTC -> still 2026-12-12 in Cairo
  const winterLate = new Date('2026-12-12T21:30:00Z');
  assert.equal(analyticsEngine.toLocalDayKey(winterLate, 'Africa/Cairo'), '2026-12-12');
  // 2026-07-15 22:30 UTC = 2026-07-16 01:30 Cairo (UTC+3 DST)
  const summerDst = new Date('2026-07-15T22:30:00Z');
  assert.equal(analyticsEngine.toLocalDayKey(summerDst, 'Africa/Cairo'), '2026-07-16');
});

test('AnalyticsEngine: Adhkar completed counts completed items only, unlogged days are null in chartSeries', () => {
  const now = new Date('2026-12-12T20:00:00+02:00');
  const fullDay = {
    prayers: {
      fajr: { status: 'on_time' }, dhuhr: { status: 'on_time' }, asr: { status: 'on_time' },
      maghrib: { status: 'on_time' }, isha: { status: 'on_time' }
    }
  };
  const res = analyticsEngine.computeAnalytics({
    days: { '2026-12-10': fullDay, '2026-12-12': fullDay }, // 2026-12-11 unlogged
    adhkarCounts: { k1: 3, k2: 2 },
    adhkarTargets: { k1: 3, k2: 33 }
  }, now, 'Africa/Cairo');
  assert.equal(res.adhkarCompleted, 1);
  assert.equal(res.adhkarRawClicks, 5);
  const dec11 = res.chartSeries.find(c => c.dayKey === '2026-12-11');
  assert.equal(dec11.pct, null);
  assert.equal(dec11.status, 'unlogged');
});

test('RecitationEngine: alignSpokenToTarget marks confirmed, uncertain, and missing words accurately', () => {
  const words = RecitationEngine.tokenizeWords('قُلْ هُوَ اللَّهُ أَحَدٌ اللَّهُ الصَّمَدُ');
  const full = RecitationEngine.alignSpokenToTarget(words, 'قل هو الله احد الله الصمد');
  assert.equal(full.passed, true);
  assert.equal(full.confirmedCount, 6);
  assert.equal(full.missingCount, 0);

  const partial = RecitationEngine.alignSpokenToTarget(words, 'قل هو الله');
  assert.equal(partial.passed, false);
  assert.equal(partial.confirmedCount, 3);
  assert.equal(partial.missingCount, 3);
});

test('Knowledge Bank JSON: 150 verified entries with all mandatory corrections & pending review file valid', () => {
  const kb = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'knowledge.json'), 'utf8'));
  const pending = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'knowledge_pending_review.json'), 'utf8'));
  assert.equal(kb.length, 150);
  assert.ok(pending.length >= 6);
  const k66 = kb.find(x => x.id === 'k-066');
  const k82 = kb.find(x => x.id === 'k-082');
  const k45 = kb.find(x => x.id === 'k-045');
  assert.ok(k66.text.includes('الأبواء'));
  assert.equal(k82.status, 'مختلف فيه');
  assert.ok(k45.text.includes('14') && k45.text.includes('11'));
});
