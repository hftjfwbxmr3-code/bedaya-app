(function (root) {
  'use strict';
  const existing = root.BEDAYA_CONFIG || {};
  root.BEDAYA_CONFIG = Object.assign({
    SUPABASE_URL: 'https://coyrgdngxvqqqsyipdyg.supabase.co',
    SUPABASE_ANON_KEY: 'sb_publishable_haXXfBBRjNOnjTHj8ZJ2Mw_3sz7wrFt',
    ALADHAN_API_BASE: 'https://api.aladhan.com/v1',
    QURAN_API_URL: 'https://api.alquran.cloud/v1/quran/quran-uthmani',
    EVERYAYAH_BASE: 'https://everyayah.com/data',
    DEFAULT_RECITER: 'Alafasy_128kbps'
  }, existing);
}(typeof globalThis !== 'undefined' ? globalThis : this));
