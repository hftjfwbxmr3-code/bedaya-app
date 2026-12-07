/**
 * Bedaya Quran Data Integrity Validator
 * Ensures fetched Quran data (e.g. from Al Quran Cloud API: quran-uthmani)
 * has all 114 surahs, exact ayah counts, valid ordering, and non-empty text.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BedayaQuranValidator = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Canonical ayah counts for Surahs 1..114 (Hafs / Kufi count)
  const EXPECTED_AYAH_COUNTS = Object.freeze([
    7, 286, 200, 176, 120, 165, 206, 75, 129, 109,
    123, 111, 43, 52, 99, 128, 111, 110, 98, 135,
    112, 78, 118, 64, 77, 227, 93, 88, 69, 60,
    34, 30, 73, 54, 45, 83, 182, 88, 75, 85,
    54, 53, 89, 59, 37, 35, 38, 29, 18, 45,
    60, 49, 62, 55, 78, 96, 29, 22, 24, 13,
    14, 11, 11, 18, 12, 12, 30, 52, 52, 44,
    28, 28, 20, 56, 40, 31, 50, 40, 46, 42,
    29, 19, 36, 25, 22, 17, 19, 26, 30, 20,
    15, 21, 11, 8, 8, 19, 5, 8, 8, 11,
    11, 8, 3, 9, 5, 4, 7, 3, 6, 3,
    5, 4, 5, 6
  ]);

  const TOTAL_SURAHS = 114;
  const TOTAL_AYAHS = 6236;

  function validateSingleSurah(surah, expectedNumber) {
    if (!surah || typeof surah !== 'object') {
      return { valid: false, error: `السورة رقم ${expectedNumber} غير صالحة.` };
    }
    if (Number(surah.number) !== expectedNumber) {
      return { valid: false, error: `ترتيب السورة غير صحيح: متوقع ${expectedNumber} ووجد ${surah.number}.` };
    }
    if (!Array.isArray(surah.ayahs)) {
      return { valid: false, error: `آيات السورة ${expectedNumber} مفقودة.` };
    }
    const expectedAyahs = EXPECTED_AYAH_COUNTS[expectedNumber - 1];
    if (surah.ayahs.length !== expectedAyahs) {
      return {
        valid: false,
        error: `عدد آيات السورة ${expectedNumber} غير مكتمل: متوقع ${expectedAyahs} ووجد ${surah.ayahs.length}.`
      };
    }
    for (let i = 0; i < surah.ayahs.length; i++) {
      const a = surah.ayahs[i];
      if (!a || Number(a.numberInSurah) !== i + 1) {
        return { valid: false, error: `ترتيب الآية ${i + 1} في السورة ${expectedNumber} غير سليم.` };
      }
      if (typeof a.text !== 'string' || a.text.trim().length < 2) {
        return { valid: false, error: `نص الآية ${i + 1} في السورة ${expectedNumber} فارغ أو تالف.` };
      }
    }
    return { valid: true, error: null };
  }

  function validateFullQuran(surahs) {
    if (!Array.isArray(surahs) || surahs.length !== TOTAL_SURAHS) {
      return {
        valid: false,
        error: `عدد السور غير مكتمل: متوقع ${TOTAL_SURAHS} سورة ووجد ${Array.isArray(surahs) ? surahs.length : 0}.`
      };
    }
    let total = 0;
    for (let i = 0; i < TOTAL_SURAHS; i++) {
      const check = validateSingleSurah(surahs[i], i + 1);
      if (!check.valid) return check;
      total += surahs[i].ayahs.length;
    }
    if (total !== TOTAL_AYAHS) {
      return { valid: false, error: `إجمالي الآيات غير مطابق: متوقع ${TOTAL_AYAHS} ووجد ${total}.` };
    }
    return { valid: true, error: null, totalSurahs: TOTAL_SURAHS, totalAyahs: total };
  }

  return {
    EXPECTED_AYAH_COUNTS,
    TOTAL_SURAHS,
    TOTAL_AYAHS,
    validateSingleSurah,
    validateFullQuran
  };
}));
