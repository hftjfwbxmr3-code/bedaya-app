/**
 * Bedaya Prayer, Adhan & Iqama Pure Timing Engine
 * Computes current prayer, next prayer, remaining countdown, and Iqama countdowns.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BedayaPrayerAlerts = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PRAYER_ORDER = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
  const DEFAULT_IQAMA_MINUTES = Object.freeze({
    fajr: 20,
    dhuhr: 15,
    asr: 15,
    maghrib: 10,
    isha: 15
  });

  /**
   * @param {Object} timingsMins - { fajr: number, dhuhr: number, asr: number, maghrib: number, isha: number } in minutes since 00:00
   * @param {number} nowMins - current time in minutes since 00:00 (can include fractional seconds, e.g. 14*60 + 30 + 15/60)
   * @param {Object} iqamaOffsets - { fajr: 20, ... }
   */
  function getPrayerStatusSnapshot(timingsMins, nowMins, iqamaOffsets = DEFAULT_IQAMA_MINUTES) {
    if (!timingsMins || !Number.isFinite(nowMins)) {
      return { currentPrayer: null, nextPrayer: 'fajr', remainingSeconds: 0, activeIqama: null };
    }

    let currentPrayer = null;
    let nextPrayer = null;
    let nextPrayerMins = null;

    for (const id of PRAYER_ORDER) {
      const t = Number(timingsMins[id]);
      if (!Number.isFinite(t)) continue;
      if (nowMins >= t) {
        currentPrayer = id;
      } else if (!nextPrayer) {
        nextPrayer = id;
        nextPrayerMins = t;
      }
    }

    if (!nextPrayer) {
      nextPrayer = 'fajr';
      nextPrayerMins = Number(timingsMins.fajr) + 1440;
    }

    const remainingSeconds = Math.max(0, Math.round((nextPrayerMins - nowMins) * 60));

    // Check if we are currently in an Iqama window after the currentPrayer's Adhan
    let activeIqama = null;
    if (currentPrayer && Number.isFinite(timingsMins[currentPrayer])) {
      const adhanStart = Number(timingsMins[currentPrayer]);
      const offsetMins = Math.max(1, Number(iqamaOffsets?.[currentPrayer] ?? DEFAULT_IQAMA_MINUTES[currentPrayer] ?? 15));
      const iqamaAt = adhanStart + offsetMins;
      if (nowMins >= adhanStart && nowMins < iqamaAt) {
        activeIqama = {
          prayerId: currentPrayer,
          iqamaAtMins: iqamaAt,
          remainingSeconds: Math.max(0, Math.round((iqamaAt - nowMins) * 60)),
          offsetMinutes: offsetMins
        };
      }
    }

    return {
      currentPrayer,
      nextPrayer,
      remainingSeconds,
      activeIqama
    };
  }

  function formatCountdown(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return [hrs, mins, secs].map(n => String(n).padStart(2, '0')).join(':');
  }

  return {
    PRAYER_ORDER,
    DEFAULT_IQAMA_MINUTES,
    getPrayerStatusSnapshot,
    formatCountdown
  };
}));
