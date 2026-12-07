/**
 * Bedaya Pure Merge, Conflict Resolution & Backup Engine
 * Zero DOM/browser dependencies — runs identically in Browser & Node.js tests.
 * Follows Martin Fowler's pure-function & clean-separation principles.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BedayaMergeEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BACKUP_SCHEMA_VERSION = 2;
  const MAX_APPLIED_OPS = 2000;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
  }

  function ts(val) {
    if (!val) return 0;
    const n = typeof val === 'number' ? val : Date.parse(val);
    return Number.isFinite(n) ? n : 0;
  }

  function computeChecksum(data) {
    const str = JSON.stringify(data);
    let hash = 2166136261;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * Apply a single idempotent delta operation (e.g. from offline queue)
   * Guarantees repeated delivery of the same opId has zero duplicate effect.
   */
  function applyIdempotentOp(state, op) {
    const next = clone(state || {});
    if (!op || !op.opId || !op.type) return next;

    if (!Array.isArray(next.appliedOpIds)) next.appliedOpIds = [];
    if (next.appliedOpIds.includes(op.opId)) {
      return next; // Idempotent: already applied
    }

    const p = op.payload || {};
    switch (op.type) {
      case 'ADHKAR_INCREMENT': {
        if (!isPlainObject(next.adhkarProgress)) next.adhkarProgress = {};
        const dateKey = String(p.date || 'undated');
        if (!isPlainObject(next.adhkarProgress[dateKey])) next.adhkarProgress[dateKey] = {};
        const cat = String(p.category || 'morning');
        if (!isPlainObject(next.adhkarProgress[dateKey][cat])) next.adhkarProgress[dateKey][cat] = {};
        const id = String(p.id);
        const cur = Number(next.adhkarProgress[dateKey][cat][id] || 0);
        const delta = Math.max(0, Number(p.delta || 1));
        const maxCount = Number.isFinite(p.target) ? Number(p.target) : Infinity;
        next.adhkarProgress[dateKey][cat][id] = Math.min(maxCount, cur + delta);
        next.adhkarTotalReads = Number(next.adhkarTotalReads || 0) + delta;
        break;
      }
      case 'ADHKAR_DECREMENT': {
        if (!isPlainObject(next.adhkarProgress)) next.adhkarProgress = {};
        const dateKey = String(p.date || 'undated');
        const cat = String(p.category || 'morning');
        const id = String(p.id);
        const cur = Number(next.adhkarProgress?.[dateKey]?.[cat]?.[id] || 0);
        if (cur > 0) {
          next.adhkarProgress[dateKey][cat][id] = cur - 1;
        }
        break;
      }
      case 'QURAN_SURAH_COMPLETED': {
        if (!isPlainObject(next.quran)) next.quran = {};
        if (!isPlainObject(next.quran.completedSurahs)) next.quran.completedSurahs = {};
        const sNum = String(p.surahNumber);
        const existing = next.quran.completedSurahs[sNum] || { count: 0, firstAt: op.createdAt || new Date().toISOString() };
        next.quran.completedSurahs[sNum] = {
          completed: true,
          count: Number(existing.count || 0) + 1,
          firstAt: existing.firstAt,
          lastAt: op.createdAt || new Date().toISOString()
        };
        break;
      }
      case 'QURAN_SURAH_UNCOMPLETED': {
        if (!isPlainObject(next.quran)) next.quran = {};
        if (!isPlainObject(next.quran.completedSurahs)) next.quran.completedSurahs = {};
        const sNum = String(p.surahNumber);
        delete next.quran.completedSurahs[sNum];
        if (!isPlainObject(next.quran.uncompletedAt)) next.quran.uncompletedAt = {};
        next.quran.uncompletedAt[sNum] = op.createdAt || new Date().toISOString();
        break;
      }
      case 'WIRD_PROGRESS': {
        if (!isPlainObject(next.wird)) next.wird = { daily: {} };
        if (!isPlainObject(next.wird.daily)) next.wird.daily = {};
        const dateKey = String(p.date || 'undated');
        const cur = next.wird.daily[dateKey] || { ayahs: 0, pages: 0 };
        next.wird.daily[dateKey] = {
          ayahs: Number(cur.ayahs || 0) + Math.max(0, Number(p.ayahsDelta || 0)),
          pages: Number(cur.pages || 0) + Math.max(0, Number(p.pagesDelta || 0)),
          updatedAt: op.createdAt || new Date().toISOString()
        };
        break;
      }
      case 'TASBIH_INCREMENT': {
        next.tasbihLifetime = Number(next.tasbihLifetime || 0) + Math.max(0, Number(p.delta || 1));
        break;
      }
      default:
        break;
    }

    next.appliedOpIds.push(op.opId);
    if (next.appliedOpIds.length > MAX_APPLIED_OPS) {
      next.appliedOpIds = next.appliedOpIds.slice(-MAX_APPLIED_OPS);
    }
    return next;
  }

  /**
   * Merge two Adhkar progress maps without losing counts from either device.
   */
  function mergeAdhkarProgress(localProg, cloudProg) {
    const out = clone(isPlainObject(cloudProg) ? cloudProg : {});
    if (!isPlainObject(localProg)) return out;

    for (const dateKey of Object.keys(localProg)) {
      if (!isPlainObject(out[dateKey])) out[dateKey] = {};
      const localDay = localProg[dateKey];
      if (!isPlainObject(localDay)) continue;

      for (const cat of Object.keys(localDay)) {
        if (!isPlainObject(out[dateKey][cat])) out[dateKey][cat] = {};
        const localCat = localDay[cat];
        if (!isPlainObject(localCat)) continue;

        for (const id of Object.keys(localCat)) {
          const lVal = Number(localCat[id] || 0);
          const cVal = Number(out[dateKey][cat][id] || 0);
          out[dateKey][cat][id] = Math.max(lVal, cVal);
        }
      }
    }
    return out;
  }

  /**
   * Merge Quran state:
   * - completedSurahs (hearts): monotonic set union; respects explicit reset only if resetAt is newer than completion.
   * - bookmarks: union deduplicated by "surah:ayah".
   * - lastRead: newest timestamp wins.
   */
  function mergeQuranState(localQ, cloudQ) {
    const l = isPlainObject(localQ) ? localQ : {};
    const c = isPlainObject(cloudQ) ? cloudQ : {};
    const resetAt = Math.max(ts(l.resetAt), ts(c.resetAt));

    const completedSurahs = {};
    const allSurahs = new Set([
      ...Object.keys(l.completedSurahs || {}),
      ...Object.keys(c.completedSurahs || {})
    ]);

    for (const sNum of allSurahs) {
      const le = l.completedSurahs?.[sNum];
      const ce = c.completedSurahs?.[sNum];
      const itemUndoTs = Math.max(ts(l.uncompletedAt?.[sNum]), ts(c.uncompletedAt?.[sNum]), resetAt);
      const latestItemTs = Math.max(ts(le?.lastAt || le?.firstAt), ts(ce?.lastAt || ce?.firstAt));
      if (itemUndoTs > 0 && latestItemTs > 0 && itemUndoTs > latestItemTs) {
        continue; // User explicitly reset or undid completion after this completion
      }
      if (le || ce) {
        completedSurahs[sNum] = {
          completed: true,
          count: Math.max(Number(le?.count || 0), Number(ce?.count || 0), 1),
          firstAt: (ts(le?.firstAt) && (!ts(ce?.firstAt) || ts(le?.firstAt) < ts(ce?.firstAt))) ? le.firstAt : (ce?.firstAt || le?.firstAt),
          lastAt: ts(le?.lastAt) >= ts(ce?.lastAt) ? (le?.lastAt || ce?.lastAt) : ce?.lastAt
        };
      }
    }

    const bookmarkMap = new Map();
    for (const bm of [...(c.bookmarks || []), ...(l.bookmarks || [])]) {
      if (!bm || bm.surah == null || bm.ayah == null) continue;
      const key = `${bm.surah}:${bm.ayah}`;
      if (!bookmarkMap.has(key) || ts(bm.createdAt) > ts(bookmarkMap.get(key).createdAt)) {
        bookmarkMap.set(key, clone(bm));
      }
    }

    const lastRead = ts(l.lastRead?.updatedAt) >= ts(c.lastRead?.updatedAt)
      ? clone(l.lastRead || c.lastRead || null)
      : clone(c.lastRead);

    const uncompletedAt = Object.assign({}, c.uncompletedAt || {}, l.uncompletedAt || {});
    return {
      completedSurahs,
      uncompletedAt,
      bookmarks: Array.from(bookmarkMap.values()),
      lastRead,
      resetAt: resetAt ? new Date(resetAt).toISOString() : null
    };
  }

  /**
   * Merge Khatmas & Daily Wird
   */
  function mergeWirdAndKhatmas(localW, cloudW) {
    const l = isPlainObject(localW) ? localW : {};
    const c = isPlainObject(cloudW) ? cloudW : {};

    const daily = clone(isPlainObject(c.daily) ? c.daily : {});
    if (isPlainObject(l.daily)) {
      for (const d of Object.keys(l.daily)) {
        const ld = l.daily[d] || {};
        const cd = daily[d] || {};
        daily[d] = {
          ayahs: Math.max(Number(ld.ayahs || 0), Number(cd.ayahs || 0)),
          pages: Math.max(Number(ld.pages || 0), Number(cd.pages || 0)),
          updatedAt: ts(ld.updatedAt) >= ts(cd.updatedAt) ? ld.updatedAt : cd.updatedAt
        };
      }
    }

    const khatmaMap = new Map();
    for (const k of [...(c.khatmas || []), ...(l.khatmas || [])]) {
      if (!k || !k.id) continue;
      const prev = khatmaMap.get(k.id);
      if (!prev) {
        khatmaMap.set(k.id, clone(k));
      } else {
        khatmaMap.set(k.id, {
          ...prev,
          ...k,
          pagesRead: Math.max(Number(prev.pagesRead || 0), Number(k.pagesRead || 0)),
          ayahsRead: Math.max(Number(prev.ayahsRead || 0), Number(k.ayahsRead || 0)),
          completed: Boolean(prev.completed || k.completed),
          updatedAt: ts(k.updatedAt) >= ts(prev.updatedAt) ? k.updatedAt : prev.updatedAt
        });
      }
    }

    return {
      daily,
      khatmas: Array.from(khatmaMap.values()),
      goalType: ts(l.updatedAt) >= ts(c.updatedAt) ? (l.goalType || c.goalType || 'pages') : (c.goalType || 'pages'),
      goalAmount: ts(l.updatedAt) >= ts(c.updatedAt) ? (l.goalAmount || c.goalAmount || 4) : (c.goalAmount || 4),
      updatedAt: ts(l.updatedAt) >= ts(c.updatedAt) ? l.updatedAt : c.updatedAt
    };
  }

  /**
   * Merge daily prayer/habit logs
   */
  function mergeDays(localDays, cloudDays) {
    const out = clone(isPlainObject(cloudDays) ? cloudDays : {});
    if (!isPlainObject(localDays)) return out;

    for (const dayKey of Object.keys(localDays)) {
      if (!isPlainObject(out[dayKey])) {
        out[dayKey] = clone(localDays[dayKey]);
        continue;
      }
      const lDay = localDays[dayKey];
      const cDay = out[dayKey];
      const mergedPrayers = clone(cDay.prayers || {});
      if (isPlainObject(lDay.prayers)) {
        for (const pId of Object.keys(lDay.prayers)) {
          const lp = lDay.prayers[pId];
          const cp = mergedPrayers[pId];
          if (!cp) {
            mergedPrayers[pId] = clone(lp);
          } else if (ts(lp?.updatedAt) >= ts(cp?.updatedAt)) {
            mergedPrayers[pId] = clone(lp);
          }
        }
      }
      out[dayKey] = {
        ...cDay,
        ...lDay,
        prayers: mergedPrayers,
        tasbih: Math.max(Number(lDay.tasbih || 0), Number(cDay.tasbih || 0))
      };
    }
    return out;
  }

  /**
   * Full deterministic state merge between local and cloud states + optional pending queue ops
   */
  function mergeFullState(localState, cloudState, pendingOps = []) {
    const l = isPlainObject(localState) ? localState : {};
    const c = isPlainObject(cloudState) ? cloudState : {};

    const settings = ts(l.settingsUpdatedAt) >= ts(c.settingsUpdatedAt)
      ? clone(l.settings || c.settings || {})
      : clone(c.settings || {});

    const appliedOpIds = Array.from(new Set([
      ...(Array.isArray(c.appliedOpIds) ? c.appliedOpIds : []),
      ...(Array.isArray(l.appliedOpIds) ? l.appliedOpIds : [])
    ])).slice(-MAX_APPLIED_OPS);

    let merged = {
      ...clone(c),
      ...clone(l),
      settings,
      settingsUpdatedAt: Math.max(ts(l.settingsUpdatedAt), ts(c.settingsUpdatedAt)),
      days: mergeDays(l.days, c.days),
      adhkarProgress: mergeAdhkarProgress(l.adhkarProgress, c.adhkarProgress),
      adhkarTotalReads: Math.max(Number(l.adhkarTotalReads || 0), Number(c.adhkarTotalReads || 0)),
      tasbihLifetime: Math.max(Number(l.tasbihLifetime || 0), Number(c.tasbihLifetime || 0)),
      quran: mergeQuranState(l.quran, c.quran),
      wird: mergeWirdAndKhatmas(l.wird, c.wird),
      appliedOpIds,
      lastMergedAt: new Date().toISOString()
    };

    for (const op of pendingOps) {
      merged = applyIdempotentOp(merged, op);
    }

    return merged;
  }

  function deduplicateQueue(queue) {
    if (!Array.isArray(queue)) return [];
    const seen = new Set();
    const out = [];
    for (const op of queue) {
      if (!op || !op.opId || seen.has(op.opId)) continue;
      seen.add(op.opId);
      out.push(op);
    }
    return out;
  }

  function exportBackupPayload(state) {
    const cleanData = clone(state || {});
    return {
      app: 'bedaya',
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      checksum: computeChecksum(cleanData),
      data: cleanData
    };
  }

  function validateBackupPayload(payload) {
    if (!isPlainObject(payload)) {
      return { valid: false, error: 'الملف ليس بصيغة JSON صالحة.' };
    }
    if (payload.app !== 'bedaya') {
      return { valid: false, error: 'هذا الملف لا يخص تطبيق بداية.' };
    }
    if (!isPlainObject(payload.data)) {
      return { valid: false, error: 'بيانات النسخة الاحتياطية ناقصة أو تالفة.' };
    }
    if (payload.checksum && payload.checksum !== computeChecksum(payload.data)) {
      return { valid: false, error: 'فشل التحقق من سلامة الملف (Checksum mismatch) — ربما تم تعديله أو تلفه.' };
    }
    return { valid: true, error: null };
  }

  function importBackupSafe(currentState, payload, mode = 'merge') {
    const check = validateBackupPayload(payload);
    if (!check.valid) {
      throw new Error(check.error);
    }
    if (mode === 'replace') {
      return clone(payload.data);
    }
    return mergeFullState(currentState, payload.data, []);
  }

  return {
    BACKUP_SCHEMA_VERSION,
    computeChecksum,
    applyIdempotentOp,
    mergeAdhkarProgress,
    mergeQuranState,
    mergeWirdAndKhatmas,
    mergeDays,
    mergeFullState,
    deduplicateQueue,
    exportBackupPayload,
    validateBackupPayload,
    importBackupSafe
  };
}));
