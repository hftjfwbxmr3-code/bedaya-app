/**
 * Bedaya Public Runtime Configuration
 * NOTE: Contains ONLY public/anon identifiers (safe for frontend when RLS is enabled).
 * Never place service_role keys or private secrets here.
 */
(function (root) {
  'use strict';
  const existing = root.BEDAYA_CONFIG || {};
  root.BEDAYA_CONFIG = Object.assign({
    // Fill these two values after creating your free Supabase project (see DEPLOYMENT_GUIDE.md)
    SUPABASE_URL: 'https://coyrgdngxvqqqsyipdyg.supabase.co',
    SUPABASE_ANON_KEY: 'sb_publishable_haXXfBBRjNOnjTHj8ZJ2Mw_3sz7wrFt',
    // Verified public Islamic APIs
    ALADHAN_API_BASE: 'https://api.aladhan.com/v1',
    QURAN_API_URL: 'https://api.alquran.cloud/v1/quran/quran-uthmani',
    EVERYAYAH_BASE: 'https://everyayah.com/data',
    DEFAULT_RECITER: 'Alafasy_128kbps',
    VAPID_PUBLIC_KEY: 'BF5tLg2yUIY-h7WPwg01LH7M80TMZnPvikf3gy_AsrAcOrPifHEOgHG_16FmWbIVDnT2sayPb63kf5gx_KUBPyQ'
  }, existing);
}(typeof globalThis !== 'undefined' ? globalThis : this));
