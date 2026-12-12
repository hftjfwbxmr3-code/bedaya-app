/**
 * Bedaya v2 UI & Feature Bridge
 * Connects BedayaSyncManager, BedayaQuranValidator, BedayaWirdEngine, and BedayaPrayerAlerts
 * to the existing Bedaya DOM without breaking any original features.
 */
(function (root) {
  'use strict';

  const SyncMod = root.BedayaStorageSync;
  const MergeMod = root.BedayaMergeEngine;
  const QuranVal = root.BedayaQuranValidator;
  const WirdMod = root.BedayaWirdEngine;
  const PrayerMod = root.BedayaPrayerAlerts;

  if (!SyncMod || !MergeMod || !QuranVal || !WirdMod || !PrayerMod) {
    console.warn('Bedaya v2 core modules missing; bridge skipped.');
    return;
  }

  const CFG = root.BEDAYA_CONFIG || {};
  const syncMgr = new SyncMod.BedayaSyncManager({ config: CFG });

  let quranData = null;
  let activeSurahNum = 1;
  let audioEl = null;
  let playingAyahNum = 0;
  let isContinuousPlay = false;
  let isPaused = false;
  let adhkarFontScale = 100;
  let quranFontScale = 100;
  let sharedAudioCtx = null;

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDisplaySurahName(name) {
    return String(name ?? '')
      .replace(/\u0671/g, 'ا')
      .replace(/[\u0670\u06D6-\u06ED]/g, '')
      .trim();
  }

  function getAudioCtx() {
    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  }

  let adhanAudioEl = null;
  const REAL_ADHAN_URLS = {
    adhan: 'https://www.islamcan.com/audio/adhan/azan2.mp3',
    iqama: 'https://www.islamcan.com/audio/adhan/azan1.mp3'
  };

  function stopLoudAlert() {
    try {
      if (adhanAudioEl) {
        adhanAudioEl.pause();
        adhanAudioEl.currentTime = 0;
      }
    } catch (_) {}
  }

  function playFallbackChime(kind = 'adhan') {
    try {
      const ctx = getAudioCtx();
      if (!ctx) return;
      const master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
      const notes = kind === 'iqama' ? [587.33, 783.99] : [440.00, 554.37, 659.25];
      notes.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        const start = ctx.currentTime + idx * 0.22;
        g.gain.setValueAtTime(0.001, start);
        g.gain.exponentialRampToValueAtTime(0.35, start + 0.04);
        g.gain.exponentialRampToValueAtTime(0.001, start + 0.75);
        osc.connect(g);
        g.connect(master);
        osc.start(start);
        osc.stop(start + 0.8);
      });
    } catch (_) {}
  }

  /**
   * Real Muezzin Adhan MP3 playback (replaces robotic SpeechSynthesis), with gentle chime offline fallback
   */
  function playLoudAlert(kind = 'adhan') {
    try {
      stopLoudAlert();
      const src = REAL_ADHAN_URLS[kind] || REAL_ADHAN_URLS.adhan;
      if (!adhanAudioEl) adhanAudioEl = new Audio();
      adhanAudioEl.src = src;
      adhanAudioEl.volume = 1.0;
      adhanAudioEl.onerror = () => playFallbackChime(kind);
      const p = adhanAudioEl.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => playFallbackChime(kind));
      }
    } catch (_) {
      playFallbackChime(kind);
    }
  }
  root.BedayaPlayAdhan = playLoudAlert;
  root.BedayaStopAdhan = stopLoudAlert;

  function renderSyncPill(snap) {
    const pill = document.getElementById('bedaya-sync-pill');
    if (!pill) return;
    const labels = {
      synced: { text: '☁️ متزامن', cls: 'bg-emerald-500/25 border-emerald-300/40 text-white' },
      syncing: { text: '⏳ مزامنة...', cls: 'bg-amber-500/30 border-amber-300/50 text-white' },
      offline: { text: `📡 أوفلاين${snap.pendingCount ? ` (${snap.pendingCount})` : ''}`, cls: 'bg-slate-600/80 border-white/25 text-white' },
      local_only: { text: '💾 حفظ محلي', cls: 'bg-white/15 border-white/25 text-white' },
      error: { text: '⚠️ المزامنة متوقفة', cls: 'bg-rose-600/90 border-rose-300/50 text-white' }
    };
    const meta = labels[snap.syncStatus] || labels.local_only;
    pill.className = `px-2.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition shrink-0 ${meta.cls}`;
    pill.textContent = meta.text;
  }

  function injectHeaderControls() {
    if (document.getElementById('bedaya-sync-pill')) return;
    // Place cleanly inside the existing top header action bar (next to تجربة الصوت / م. زياد أسامة)
    const soundBtn = document.getElementById('btnTestChime') || document.getElementById('btnTestSound') || document.getElementById('themeSelector');
    const targetRow = soundBtn ? soundBtn.parentElement : document.querySelector('header');

    const pill = document.createElement('button');
    pill.id = 'bedaya-sync-pill';
    pill.type = 'button';
    pill.title = 'الحساب والمزامنة والنسخ الاحتياطي';
    pill.className = 'px-2.5 py-1.5 rounded-xl text-xs font-bold border bg-white/15 border-white/25 text-white cursor-pointer shrink-0';
    pill.textContent = '💾 حفظ محلي';
    pill.addEventListener('click', openSyncBackupModal);

    const shareBtn = document.createElement('button');
    shareBtn.id = 'bedaya-share-btn';
    shareBtn.type = 'button';
    shareBtn.title = 'مشاركة رابط تطبيق بداية';
    shareBtn.className = 'px-2.5 py-1.5 rounded-xl text-xs font-bold border bg-white/15 border-white/25 text-white cursor-pointer shrink-0 hover:bg-white/25 transition';
    shareBtn.textContent = '📤 مشاركة';
    shareBtn.addEventListener('click', async () => {
      const shareData = {
        title: 'تطبيق بداية — Bedaya',
        text: 'عملت تطبيق «بداية» لمتابعة الصلوات والأذكار والقرآن في مكان واحد:',
        url: location.href.split('#')[0]
      };
      try {
        if (navigator.share) {
          await navigator.share(shareData);
          return;
        }
      } catch (_) {}
      try {
        await navigator.clipboard.writeText(shareData.url);
        if (root.BedayaCore?.showToast) root.BedayaCore.showToast('✓ تم نسخ رابط التطبيق للمشاركة');
      } catch (_) {}
    });

    if (targetRow) {
      targetRow.appendChild(shareBtn);
      targetRow.appendChild(pill);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'fixed top-2 left-2 z-40';
      wrap.appendChild(pill);
      document.body.appendChild(wrap);
    }
  }

  function openSyncBackupModal() {
    let modal = document.getElementById('bedaya-v2-sync-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'bedaya-v2-sync-modal';
      modal.className = 'fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4';
      modal.innerHTML = `
        <div class="bg-parchment text-ink border border-sandstone rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto" dir="rtl">
          <div class="flex items-center justify-between border-b border-sandstone pb-3">
            <h3 class="text-lg font-extrabold text-emeraldDeep">☁️ الحساب والمزامنة والنسخ الاحتياطي</h3>
            <button type="button" id="b2-close-sync-modal" class="px-2.5 py-1 rounded-lg bg-black/10 font-bold">✕</button>
          </div>
          <div id="b2-sync-status-box" class="p-3 rounded-xl bg-alabaster border border-sandstone text-sm space-y-1"></div>
          <div class="p-3.5 rounded-xl bg-alabaster border border-sandstone space-y-2.5">
            <div class="font-extrabold text-sm text-emeraldDeep">حفظ تقدمك على السحابة (لفتحه من أي موبايل تاني)</div>
            <p class="text-xs text-stoneMuted leading-relaxed">
              تقدمك بيتحفظ تلقائيًا كزائر على جهازك بدون تسجيل. لو حابب تربطه بحساب دائم:
              اكتب <strong>أي إيميل حقيقي ليك</strong> واختر <strong>كلمة مرور جديدة خاصة بتطبيق بداية</strong> (6 أحرف فأكثر).
            </p>
            <input id="b2-auth-email" type="email" placeholder="البريد الإلكتروني (مثال: name@gmail.com)" class="w-full px-3 py-2 rounded-lg border border-sandstone text-sm bg-alabaster text-ink" />
            <input id="b2-auth-pass" type="password" placeholder="كلمة مرور جديدة للتطبيق (6 أحرف فأكثر)" class="w-full px-3 py-2 rounded-lg border border-sandstone text-sm bg-alabaster text-ink" />
            <div class="flex flex-wrap gap-2">
              <button id="b2-btn-link" type="button" class="px-3 py-2 rounded-lg bg-emeraldDeep text-alabaster text-xs font-bold">🆕 إنشاء حساب جديد وحفظ تقدمي</button>
              <button id="b2-btn-signin" type="button" class="px-3 py-2 rounded-lg bg-amber-700 text-white text-xs font-bold">🔑 تسجيل الدخول (عندي حساب)</button>
              <button id="b2-btn-sync-now" type="button" class="px-3 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold">🔄 مزامنة الآن</button>
            </div>
            <div id="b2-auth-msg" class="text-xs font-bold"></div>
          </div>
          <div class="p-3 rounded-xl bg-alabaster border border-sandstone space-y-2">
            <div class="font-bold text-sm text-emeraldDeep">النسخ الاحتياطي اليدوي (JSON + Checksum)</div>
            <div class="flex flex-wrap gap-2">
              <button id="b2-btn-export" type="button" class="px-3 py-2 rounded-lg bg-emeraldDeep text-alabaster text-xs font-bold">⬇️ تصدير نسخة احتياطية</button>
              <label class="px-3 py-2 rounded-lg bg-stone-700 text-white text-xs font-bold cursor-pointer">
                ⬆️ استيراد / دمج نسخة
                <input id="b2-file-import" type="file" accept=".json,application/json" class="hidden" />
              </label>
            </div>
            <div id="b2-backup-msg" class="text-xs font-semibold"></div>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      document.getElementById('b2-close-sync-modal').onclick = () => modal.classList.add('hidden');
      document.getElementById('b2-btn-sync-now').onclick = async () => {
        const msg = document.getElementById('b2-auth-msg');
        msg.textContent = '⏳ جاري المزامنة...';
        const res = await syncMgr.syncNow();
        msg.textContent = res.ok ? '✅ تمت المزامنة بنجاح!' : `⚠️ ${res.reason || res.error || 'تعذر الاتصال بالسحابة'}`;
        refreshSyncModalBox();
      };
      document.getElementById('b2-btn-link').onclick = async () => {
        const email = document.getElementById('b2-auth-email').value.trim();
        const pass = document.getElementById('b2-auth-pass').value;
        const msg = document.getElementById('b2-auth-msg');
        if (!email || !email.includes('@')) { msg.textContent = '❌ من فضلك اكتب بريدًا إلكترونيًا صحيحًا.'; return; }
        if (!pass || pass.length < 6) { msg.textContent = '❌ كلمة المرور يجب أن تكون 6 أحرف فأكثر.'; return; }
        msg.textContent = '⏳ جاري إنشاء الحساب وربط بياناتك...';
        try {
          await syncMgr.linkAccount(email, pass);
          msg.textContent = '✅ تم إنشاء الحساب وربط تقدمك بنجاح! (إذا وصلك إيميل تأكيد اضغط عليه).';
          refreshSyncModalBox();
        } catch (e) {
          msg.textContent = `❌ ${e.message}`;
        }
      };
      document.getElementById('b2-btn-signin').onclick = async () => {
        const email = document.getElementById('b2-auth-email').value.trim();
        const pass = document.getElementById('b2-auth-pass').value;
        const msg = document.getElementById('b2-auth-msg');
        if (!email || !pass) { msg.textContent = '❌ اكتب البريد الإلكتروني وكلمة المرور.'; return; }
        msg.textContent = '⏳ جاري تسجيل الدخول واستعادة البيانات...';
        try {
          await syncMgr.signInExisting(email, pass);
          msg.textContent = '✅ تم تسجيل الدخول ومزامنة بياناتك!';
          refreshSyncModalBox();
        } catch (e) {
          msg.textContent = `❌ ${e.message}`;
        }
      };
      document.getElementById('b2-btn-export').onclick = () => {
        const legacy = safeReadLegacy();
        const combined = MergeMod.mergeFullState(syncMgr.localState, legacy, []);
        const payload = MergeMod.exportBackupPayload(combined);
        try { payload.adhkarFavorites = JSON.parse(localStorage.getItem('bedaya_adhkar_favs_v1') || '[]'); } catch (_) {}
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `bedaya-backup-${todayKey()}.json`;
        a.click();
        document.getElementById('b2-backup-msg').textContent = '✅ تم تنزيل ملف النسخة الاحتياطية مع رمز التحقق.';
      };
      document.getElementById('b2-file-import').onchange = async (ev) => {
        const file = ev.target.files?.[0];
        const msg = document.getElementById('b2-backup-msg');
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          const check = MergeMod.validateBackupPayload(parsed);
          if (!check.valid) { msg.textContent = `❌ ${check.error}`; return; }
          const merged = MergeMod.importBackupSafe(syncMgr.localState, parsed, 'merge');
          if (Array.isArray(parsed.adhkarFavorites)) {
            try {
              const curFavs = JSON.parse(localStorage.getItem('bedaya_adhkar_favs_v1') || '[]');
              const map = new Map((Array.isArray(curFavs) ? curFavs : []).map(x => [x.id, x]));
              parsed.adhkarFavorites.forEach(x => { if (x && x.id && !map.has(x.id)) map.set(x.id, x); });
              localStorage.setItem('bedaya_adhkar_favs_v1', JSON.stringify(Array.from(map.values())));
            } catch (_) {}
          }
          await syncMgr.saveLocalState(merged);
          msg.textContent = '✅ تم التحقق من الملف ودمج البيانات والمفضلة بأمان دون تكرار!';
        } catch (e) {
          msg.textContent = `❌ تعذر قراءة الملف: ${e.message}`;
        }
      };
    }
    modal.classList.remove('hidden');
    refreshSyncModalBox();
  }

  function refreshSyncModalBox() {
    const box = document.getElementById('b2-sync-status-box');
    if (!box) return;
    const s = syncMgr.getStatusSnapshot();
    const statusAr = {
      synced: 'متصل ومتزامن ✅',
      syncing: 'جاري المزامنة ⏳',
      offline: 'غير متصل بالإنترنت 📡',
      local_only: 'حفظ محلي فقط 💾',
      error: 'تعذر الاتصال بالسحابة ⚠️'
    };
    box.innerHTML = `
      <div><strong>الحالة:</strong> ${escapeHtml(statusAr[s.syncStatus] || s.syncStatus)}</div>
      <div><strong>عمليات بانتظار المزامنة:</strong> ${s.pendingCount}</div>
      <div><strong>آخر مزامنة ناجحة:</strong> ${s.lastSyncedAt ? escapeHtml(new Date(s.lastSyncedAt).toLocaleString('ar-EG')) : 'لم تتم بعد'}</div>
      <div><strong>الهوية:</strong> ${s.email ? escapeHtml(s.email) : (s.userId ? `زائر مسجل (${escapeHtml(s.userId.slice(0, 8))}...)` : 'محلي في IndexedDB')}</div>
    `;
  }

  function safeReadLegacy() {
    try {
      const raw = localStorage.getItem('mihrab_os_v1');
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function enhanceAdhkarTab() {
    const tab = document.getElementById('tab-adhkar');
    if (!tab || document.getElementById('b2-adhkar-toolbar')) return;

    const toolbar = document.createElement('div');
    toolbar.id = 'b2-adhkar-toolbar';
    toolbar.className = 'p-3 rounded-2xl bg-alabaster border border-sandstone shadow-sm flex flex-wrap items-center justify-between gap-2';
    toolbar.innerHTML = `
      <input id="b2-adhkar-search" type="search" placeholder="🔍 ابحث في الأذكار..."
        class="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-sandstone bg-alabaster text-ink text-sm" />
      <div class="flex items-center gap-1.5 shrink-0">
        <button id="b2-adhkar-font-dec" type="button" class="px-3 py-1.5 rounded-lg bg-parchment border border-sandstone text-ink font-bold text-xs shrink-0">أ-</button>
        <button id="b2-adhkar-font-rst" type="button" class="px-3 py-1.5 rounded-lg bg-parchment border border-sandstone text-ink font-bold text-xs shrink-0">أ</button>
        <button id="b2-adhkar-font-inc" type="button" class="px-3 py-1.5 rounded-lg bg-parchment border border-sandstone text-ink font-bold text-xs shrink-0">أ+</button>
      </div>
    `;
    tab.prepend(toolbar);

    const applyFont = () => {
      tab.querySelectorAll('p, .adhkar-text').forEach(el => {
        el.style.fontSize = `${adhkarFontScale}%`;
      });
    };
    document.getElementById('b2-adhkar-font-dec').onclick = () => { adhkarFontScale = Math.max(85, adhkarFontScale - 10); applyFont(); };
    document.getElementById('b2-adhkar-font-rst').onclick = () => { adhkarFontScale = 100; applyFont(); };
    document.getElementById('b2-adhkar-font-inc').onclick = () => { adhkarFontScale = Math.min(150, adhkarFontScale + 10); applyFont(); };

    document.getElementById('b2-adhkar-search').addEventListener('input', (e) => {
      const q = e.target.value.trim();
      const cards = tab.querySelectorAll('[data-dhikr-card], [data-fav-card], #b2-hisn-items > div');
      cards.forEach(c => {
        const txt = c.textContent || '';
        c.style.display = (!q || txt.includes(q)) ? '' : 'none';
      });
    });

    // Adhkar Favorites Store v17 (Star ☆/⭐, Toast, Tap-to-Count in Favorites, localStorage + Local Save link)
    const FAV_KEY = 'bedaya_adhkar_favs_v1';
    const FAV_COUNT_KEY = 'bedaya_adhkar_fav_counts_v1';
    let favToastTimer = null;
    const showFavToast = (text) => {
      let toast = document.getElementById('b2-fav-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'b2-fav-toast';
        toast.className = 'fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-emeraldDeep text-alabaster border border-goldAntique shadow-lg text-xs font-bold transition-opacity duration-200 pointer-events-none';
        document.body.appendChild(toast);
      }
      toast.textContent = text;
      toast.style.opacity = '1';
      toast.style.display = 'block';
      clearTimeout(favToastTimer);
      favToastTimer = setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => { toast.style.display = 'none'; }, 220);
      }, 2200);
    };

    const loadFavs = () => {
      try {
        const arr = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
        return Array.isArray(arr) ? arr : [];
      } catch (_) { return []; }
    };
    const saveFavs = (arr) => {
      try { localStorage.setItem(FAV_KEY, JSON.stringify(arr)); } catch (_) {}
      try {
        if (syncMgr && syncMgr.localState) {
          syncMgr.localState.adhkarFavorites = arr;
          syncMgr.saveLocalState(syncMgr.localState).catch(() => {});
        }
      } catch (_) {}
    };
    const getCanonicalMainDhikr = (id) => {
      try {
        const data = root.BedayaCore?.getAdhkarData?.();
        if (!data) return null;
        for (const list of Object.values(data)) {
          if (!Array.isArray(list)) continue;
          const found = list.find(x => x.id === id);
          if (found) return found;
        }
      } catch (_) {}
      return null;
    };

    const loadFavCounts = () => {
      try {
        const raw = JSON.parse(localStorage.getItem(FAV_COUNT_KEY) || '{}');
        if (raw && raw.date === todayKey() && raw.counts) return raw.counts;
      } catch (_) {}
      return {};
    };
    const saveFavCounts = (counts) => {
      try {
        localStorage.setItem(FAV_COUNT_KEY, JSON.stringify({ date: todayKey(), counts }));
      } catch (_) {}
    };
    const getEffectiveFavCount = (id) => {
      const coreCounts = root.BedayaCore?.getState?.()?.adhkarCounts;
      if (getCanonicalMainDhikr(id) && coreCounts && coreCounts[id] != null) {
        return Number(coreCounts[id] || 0);
      }
      return Number(loadFavCounts()[id] || 0);
    };
    const incrementEffectiveFavCount = (id, target) => {
      const core = root.BedayaCore;
      if (getCanonicalMainDhikr(id) && core?.getState) {
        core.pushUndo?.('عدّ ذكر');
        const st = core.getState();
        st.adhkarCounts = st.adhkarCounts || {};
        const cur = Number(st.adhkarCounts[id] || 0);
        st.adhkarCounts[id] = cur >= target ? 0 : cur + 1;
        core.saveState?.();
        core.renderAdhkar?.();
        return;
      }
      const nextCounts = loadFavCounts();
      const cur = Number(nextCounts[id] || 0);
      nextCounts[id] = cur >= target ? 0 : cur + 1;
      saveFavCounts(nextCounts);
    };

    const isFav = (id) => loadFavs().some(x => x.id === id);
    const toggleFavItem = (item) => {
      const favs = loadFavs();
      const idx = favs.findIndex(x => x.id === item.id);
      let added = false;
      if (idx >= 0) {
        favs.splice(idx, 1);
      } else {
        favs.push(item);
        added = true;
      }
      saveFavs(favs);
      updateFavBtnLabel();
      decorateMainAdhkarStars();
      if (typeof renderHisnCurrent === 'function') renderHisnCurrent();
      if (typeof renderFavsBox === 'function') renderFavsBox();
      showFavToast(added ? '⭐ تمت الإضافة للمفضلة' : 'تمت الإزالة من المفضلة');
    };
    root.BedayaFavs = { isFav, toggleFavItem, loadFavs };

    const cardsBox = document.getElementById('adhkarCardsContainer');
    const filterBar = tab.querySelector('.adhkar-filter-btn')?.parentElement;
    let renderHisnCurrent = null;

    // Favorites container
    let favsBox = document.getElementById('b2-favs-box');
    if (!favsBox) {
      favsBox = document.createElement('div');
      favsBox.id = 'b2-favs-box';
      favsBox.className = 'p-4 rounded-2xl bg-alabaster border border-sandstone shadow-sm space-y-3 mt-2 hidden';
      favsBox.style.display = 'none';
      tab.appendChild(favsBox);
    }

    function renderFavsBox() {
      const favs = loadFavs();
      if (!favs.length) {
        favsBox.innerHTML = `
          <div class="text-center py-8 px-4 space-y-2">
            <div class="text-3xl">☆</div>
            <p class="text-sm font-bold text-emeraldDeep leading-relaxed">لم تقم بإضافة أي أذكار للمفضلة بعد.. اضغط على علامة النجمة بجانب أي ذكر لحفظه هنا</p>
          </div>
        `;
        return;
      }
      favsBox.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <h3 class="font-extrabold text-emeraldDeep text-base">⭐ الأذكار والأدعية المفضلة (${favs.length})</h3>
          <span class="text-[11px] text-stoneMuted font-semibold">اضغط على الكارت للعدّ</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          ${favs.map(item => {
            const target = Number(item.target || 1);
            const count = getEffectiveFavCount(item.id);
            const done = count >= target;
            return `
              <div data-fav-card="${escapeHtml(item.id)}" data-fav-target="${target}" class="p-4 rounded-2xl border transition cursor-pointer select-none flex flex-col justify-between space-y-3 ${done ? 'bg-emeraldSoft border-emeraldMid' : 'bg-parchment border-sandstone hover:border-goldAntique'}">
                <div class="space-y-2">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                      <h4 class="font-bold text-emeraldDeep text-sm">${escapeHtml(item.title || 'ذكر مفضل')}</h4>
                      ${item.source ? `<span class="text-[11px] text-goldDark font-semibold block mt-0.5">${escapeHtml(item.source)}</span>` : ''}
                    </div>
                    <button type="button" data-remove-fav="${escapeHtml(item.id)}" class="px-2 py-0.5 rounded-full bg-emeraldDeep text-amber-300 border border-emeraldDeep text-sm shrink-0 hover:scale-110 transition" title="إزالة من المفضلة">⭐</button>
                  </div>
                  <p class="adhkar-text font-sacred text-lg text-ink leading-loose" style="font-size:${adhkarFontScale}%" dir="rtl">${escapeHtml(item.text || '')}</p>
                </div>
                <div class="flex items-center justify-between pt-2 border-t border-sandstone/70 text-xs">
                  <span class="font-bold ${done ? 'text-emeraldDeep' : 'text-stoneMuted'}">${done ? '✓ اكتمل التكرار' : 'اضغط للعدّ'}</span>
                  <span class="px-2.5 py-1 rounded-full bg-alabaster border border-sandstone font-extrabold text-emeraldDeep tabular-nums">${count} / ${target}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
      favsBox.querySelectorAll('[data-remove-fav]').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          toggleFavItem({ id: btn.dataset.removeFav });
        });
      });
      favsBox.querySelectorAll('[data-fav-card]').forEach(card => {
        card.addEventListener('click', () => {
          const id = card.dataset.favCard;
          const target = Number(card.dataset.favTarget || 1);
          incrementEffectiveFavCount(id, target);
          renderFavsBox();
        });
      });
    }

    function updateFavBtnLabel() {
      const fb = document.getElementById('b2-favs-subtab-btn');
      if (!fb) return;
      const count = loadFavs().length;
      fb.textContent = count > 0 ? `⭐ المفضلة (${count})` : '⭐ المفضلة';
    }

    function decorateMainAdhkarStars() {
      if (!cardsBox) return;
      cardsBox.querySelectorAll('[data-dhikr-card]').forEach(card => {
        const id = card.dataset.dhikrCard;
        const headerRow = card.querySelector('h4')?.parentElement;
        if (!headerRow) return;
        let starBtn = headerRow.querySelector('[data-main-fav-btn]');
        if (!starBtn) {
          starBtn = document.createElement('button');
          starBtn.type = 'button';
          starBtn.dataset.mainFavBtn = id;
          starBtn.title = 'إضافة إلى المفضلة';
          starBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const canon = getCanonicalMainDhikr(id);
            const item = canon
              ? { id: canon.id, title: canon.title, text: canon.text, target: canon.target, source: canon.source }
              : {
                  id,
                  title: card.querySelector('h4')?.textContent?.trim() || '',
                  text: Array.from(card.querySelectorAll('p')).map(p => p.textContent.trim()).filter(Boolean).join('\n'),
                  target: Number(card.dataset.dhikrTarget || 1),
                  source: headerRow.querySelector('span')?.textContent?.trim() || ''
                };
            toggleFavItem(item);
          });
          headerRow.appendChild(starBtn);
        }
        const liked = isFav(id);
        starBtn.textContent = liked ? '⭐' : '☆';
        starBtn.className = liked
          ? 'px-2 py-0.5 rounded-full bg-emeraldDeep text-amber-300 border border-emeraldDeep text-sm shrink-0 hover:scale-110 transition'
          : 'px-2 py-0.5 rounded-full bg-alabaster text-stoneMuted border border-sandstone text-sm shrink-0 hover:border-goldAntique hover:scale-110 transition';
      });
    }

    if (cardsBox && !cardsBox.dataset.b2HeartObserved) {
      cardsBox.dataset.b2HeartObserved = '1';
      decorateMainAdhkarStars();
      const obs = new MutationObserver(() => decorateMainAdhkarStars());
      obs.observe(cardsBox, { childList: true });
    }

    // Mount Hisn al-Muslim 35-Chapter Library as a dedicated sub-tab right next to Morning/Evening
    const chapters = root.HISN_ADHKAR_CHAPTERS;
    if (Array.isArray(chapters) && chapters.length && !document.getElementById('b2-hisn-box')) {
      const hisnBox = document.createElement('div');
      hisnBox.id = 'b2-hisn-box';
      hisnBox.className = 'p-4 rounded-2xl bg-alabaster border border-sandstone shadow-sm space-y-3 mt-2 hidden';
      hisnBox.style.display = 'none';
      hisnBox.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-extrabold text-emeraldDeep text-base">📚 حصن المسلم الشامل (${chapters.length} بابًا بالتشكيل والتخريج)</h3>
            <p class="text-xs text-stoneMuted">اختر الباب لعرض جميع أذكاره وأدعيته كاملة دون نقصان</p>
          </div>
          <select id="b2-hisn-chapter-select" class="px-3 py-2 rounded-xl border border-sandstone bg-parchment text-ink text-xs font-bold max-w-full">
            ${chapters.map((ch, idx) => `<option value="${ch.id}">${idx + 1}. ${escapeHtml(ch.title)}</option>`).join('')}
          </select>
        </div>
        <div id="b2-hisn-items" class="space-y-2.5"></div>
      `;
      tab.appendChild(hisnBox);

      const renderChapter = (chId) => {
        const ch = chapters.find(c => c.id === chId) || chapters[0];
        const listEl = document.getElementById('b2-hisn-items');
        if (!listEl || !ch) return;
        listEl.innerHTML = ch.items.map((item, idx) => {
          const repLabel = item.target === 1 ? 'مرة واحدة' : item.target === 3 ? 'ثلاث مرات' : `${item.target} مرة`;
          const fid = `hisn_${ch.id}_${idx}`;
          const liked = isFav(fid);
          const starCls = liked
            ? 'px-2 py-0.5 rounded-full bg-emeraldDeep text-amber-300 border border-emeraldDeep text-sm shrink-0 hover:scale-110 transition'
            : 'px-2 py-0.5 rounded-full bg-alabaster text-stoneMuted border border-sandstone text-sm shrink-0 hover:border-goldAntique hover:scale-110 transition';
          return `
            <div class="p-3.5 rounded-xl bg-parchment border border-sandstone space-y-2">
              <div class="flex items-center justify-between gap-2 text-xs">
                <span class="font-bold text-emeraldDeep">${idx + 1}. ${escapeHtml(ch.title)}</span>
                <div class="flex items-center gap-1.5 shrink-0">
                  <span class="px-2 py-0.5 rounded-full bg-emeraldDeep/10 text-emeraldDeep font-bold">${repLabel}</span>
                  <button type="button" data-hisn-fav-idx="${idx}" class="${starCls}" title="إضافة إلى المفضلة">${liked ? '⭐' : '☆'}</button>
                </div>
              </div>
              <p class="adhkar-text font-sacred text-base leading-loose text-ink" style="font-size:${adhkarFontScale}%" dir="rtl">${escapeHtml(item.text)}</p>
              <div class="text-[11px] text-stoneMuted font-semibold">📖 ${escapeHtml(item.source)}</div>
            </div>
          `;
        }).join('');

        listEl.querySelectorAll('[data-hisn-fav-idx]').forEach(btn => {
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const idx = Number(btn.dataset.hisnFavIdx);
            const it = ch.items[idx];
            if (!it) return;
            toggleFavItem({
              id: `hisn_${ch.id}_${idx}`,
              title: ch.title,
              text: it.text,
              target: it.target,
              source: it.source
            });
          });
        });
      };

      const sel = document.getElementById('b2-hisn-chapter-select');
      renderHisnCurrent = () => renderChapter(sel.value);
      sel.addEventListener('change', () => renderChapter(sel.value));
      renderChapter(chapters[0].id);

      if (filterBar && !document.getElementById('b2-hisn-subtab-btn')) {
        const subBtn = document.createElement('button');
        subBtn.id = 'b2-hisn-subtab-btn';
        subBtn.type = 'button';
        subBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-parchment text-ink border border-sandstone';
        subBtn.textContent = '📚 حصن المسلم الشامل';
        filterBar.appendChild(subBtn);

        const favBtn = document.createElement('button');
        favBtn.id = 'b2-favs-subtab-btn';
        favBtn.type = 'button';
        favBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-parchment text-ink border border-sandstone';
        filterBar.appendChild(favBtn);
        updateFavBtnLabel();
        renderFavsBox();

        const setSubView = (mode) => {
          subBtn.className = mode === 'hisn'
            ? 'px-3 py-1.5 rounded-lg text-xs font-bold bg-emeraldDeep text-alabaster'
            : 'px-3 py-1.5 rounded-lg text-xs font-bold bg-parchment text-ink border border-sandstone';
          favBtn.className = mode === 'favs'
            ? 'px-3 py-1.5 rounded-lg text-xs font-bold bg-emeraldDeep text-alabaster'
            : 'px-3 py-1.5 rounded-lg text-xs font-bold bg-parchment text-ink border border-sandstone';
          if (mode === 'hisn' || mode === 'favs') {
            tab.querySelectorAll('.adhkar-filter-btn').forEach(b => {
              b.className = 'adhkar-filter-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-parchment text-ink border border-sandstone';
            });
          }
          if (cardsBox) {
            cardsBox.classList.toggle('hidden', mode !== 'main');
            cardsBox.style.display = mode === 'main' ? '' : 'none';
          }
          hisnBox.classList.toggle('hidden', mode !== 'hisn');
          hisnBox.style.display = mode === 'hisn' ? '' : 'none';
          favsBox.classList.toggle('hidden', mode !== 'favs');
          favsBox.style.display = mode === 'favs' ? '' : 'none';
          if (mode === 'favs') renderFavsBox();
        };

        subBtn.addEventListener('click', () => setSubView('hisn'));
        favBtn.addEventListener('click', () => setSubView('favs'));
        tab.querySelectorAll('.adhkar-filter-btn').forEach(b => {
          b.addEventListener('click', () => setSubView('main'));
        });
      }
    }

  }

  function enhancePrayerAlertsTab() {
    const tab = document.getElementById('tab-daily');
    if (!tab || document.getElementById('b2-iqama-card')) return;

    const card = document.createElement('div');
    card.id = 'b2-iqama-card';
    card.className = 'p-4 rounded-2xl bg-alabaster border border-sandstone shadow-sm space-y-3';
    card.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="font-extrabold text-emeraldDeep text-base">🕌 تنبيهات الأذان والإقامة (صوت واضح ومرتفع)</h3>
          <p id="b2-iqama-live-status" class="text-xs text-stoneMuted mt-0.5">حدد مدة الإقامة لكل صلاة، وجرّب صوت الأذان والإقامة مباشرة.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button id="b2-test-adhan" type="button" class="px-3 py-1.5 rounded-xl bg-emeraldDeep text-alabaster text-xs font-bold">🔊 تشغيل الأذان</button>
          <button id="b2-test-iqama" type="button" class="px-3 py-1.5 rounded-xl bg-amber-700 text-white text-xs font-bold">🔔 أذان الإقامة</button>
          <button id="b2-stop-adhan" type="button" class="px-3 py-1.5 rounded-xl bg-parchment border border-sandstone text-ink text-xs font-bold">⏹ إيقاف الصوت</button>
        </div>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
        ${['fajr:الفجر', 'dhuhr:الظهر', 'asr:العصر', 'maghrib:المغرب', 'isha:العشاء'].map(item => {
          const [id, name] = item.split(':');
          const def = PrayerMod.DEFAULT_IQAMA_MINUTES[id];
          return `
            <div class="p-2 rounded-xl bg-parchment border border-sandstone text-ink space-y-1">
              <div class="font-bold text-emeraldDeep">${name}</div>
              <label class="flex items-center justify-between gap-1">
                <span>الإقامة (د):</span>
                <input data-iqama-offset="${id}" type="number" min="1" max="60" value="${def}" class="w-14 px-1.5 py-0.5 rounded border border-sandstone bg-alabaster text-ink text-center" />
              </label>
            </div>
          `;
        }).join('')}
      </div>
      <details class="text-xs text-stoneMuted bg-parchment p-2.5 rounded-xl border border-sandstone text-stoneMuted">
        <summary class="font-bold cursor-pointer text-goldDark">ℹ️ قيود تنبيهات الويب</summary>
        <ul class="list-disc pr-5 mt-1.5 space-y-1">
          <li>الأذان والإقامة يعملان بصوت واضح أثناء فتح الموقع أو وجوده في تبويب نشط.</li>
          <li>على iPhone يجب تثبيت الموقع على الشاشة الرئيسية (Add to Home Screen) لتعمل الإشعارات، وقد يؤخر وضع توفير الطاقة المؤقتات الخلفية.</li>
        </ul>
      </details>
    `;
    tab.appendChild(card);

    document.getElementById('b2-test-adhan').onclick = () => playLoudAlert('adhan');
    document.getElementById('b2-test-iqama').onclick = () => playLoudAlert('iqama');
    document.getElementById('b2-stop-adhan').onclick = () => stopLoudAlert();

    // Inject Prayer Minute Offsets (cleanly separated from Background Push)
    const offsetsWrap = document.createElement('div');
    offsetsWrap.className = 'pt-2 border-t border-sandstone space-y-2';
    const coreState = root.BedayaCore?.getState ? root.BedayaCore.getState() : null;
    const currentOffs = coreState?.prayerOffsets || { fajr: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 };
    offsetsWrap.innerHTML = `
      <div class="text-xs font-bold text-emeraldDeep">⏱️ ضبط فرق الدقائق عن المسجد (+ / - دقيقة):</div>
      <div id="b2-prayer-offsets-grid" class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
        ${['fajr:الفجر', 'dhuhr:الظهر', 'asr:العصر', 'maghrib:المغرب', 'isha:العشاء'].map(item => {
          const [id, name] = item.split(':');
          const val = Number(currentOffs[id] || 0);
          return `
            <label class="flex items-center justify-between gap-1 p-2 rounded-xl bg-parchment border border-sandstone">
              <span class="font-bold text-ink">${name}</span>
              <input data-prayer-min-offset="${id}" type="number" min="-15" max="15" value="${val}" class="w-12 px-1 py-0.5 rounded border border-sandstone bg-alabaster text-ink text-center" />
            </label>
          `;
        }).join('')}
      </div>
      <div id="b2-bg-push-box" class="pt-2 border-t border-sandstone/70 flex flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-bold text-emeraldDeep">🔔 إشعارات الخلفية (Web Push حقيقي):</span>
          <div class="flex flex-wrap gap-1.5">
            <button id="b2-enable-bg-push" type="button" class="px-3 py-1.5 rounded-xl bg-emeraldDeep text-alabaster text-xs font-bold">🔔 تفعيل الإشعارات</button>
            <button id="b2-btn-test-push" type="button" class="px-3 py-1.5 rounded-xl bg-goldDark text-alabaster text-xs font-bold hidden">🧪 إشعار تجريبي</button>
            <button id="b2-btn-disable-push" type="button" class="px-3 py-1.5 rounded-xl bg-parchment border border-sandstone text-ink text-xs font-bold hidden">🔕 إيقاف</button>
          </div>
        </div>
        <div id="b2-push-iframe-warn" class="hidden p-2 rounded-xl bg-amber-500/10 border border-amber-600/30 text-[11px] text-ink space-y-1">
          <div>⚠️ الصفحة تعمل داخل إطار (iframe مثل Google Sites)، والمتصفح يحجب طلب إذن الإشعارات وService Worker هنا.</div>
          <button id="b2-push-open-top" type="button" class="px-2.5 py-1 rounded-lg bg-emeraldDeep text-alabaster font-bold">↗️ افتح التطبيق في صفحة مستقلة لتفعيل الإشعارات</button>
        </div>
        <div id="b2-push-prefs" class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] bg-parchment p-2.5 rounded-xl border border-sandstone">
          <label class="flex items-center gap-1.5 cursor-pointer"><input id="b2-pref-prayer" type="checkbox" checked class="accent-emeraldDeep" /> <span>مواقيت الصلاة</span></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input id="b2-pref-morning" type="checkbox" checked class="accent-emeraldDeep" /> <span>أذكار الصباح</span></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input id="b2-pref-evening" type="checkbox" checked class="accent-emeraldDeep" /> <span>أذكار المساء</span></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input id="b2-pref-wird" type="checkbox" class="accent-emeraldDeep" /> <span>تذكير الورد اليومي (8 م)</span></label>
          <div class="sm:col-span-2 flex flex-wrap items-center gap-1.5 pt-1 border-t border-sandstone/60">
            <label class="flex items-center gap-1 cursor-pointer"><input id="b2-pref-custom-on" type="checkbox" class="accent-emeraldDeep" /> <span>تذكير مخصص:</span></label>
            <input id="b2-pref-custom-time" type="time" value="21:00" class="px-1.5 py-0.5 rounded border border-sandstone bg-alabaster text-ink" />
            <input id="b2-pref-custom-text" type="text" placeholder="نص التذكير..." value="تذكير يومي: حافظ على وردك وذكرك" class="flex-1 min-w-[140px] px-2 py-0.5 rounded border border-sandstone bg-alabaster text-ink" />
            <button id="b2-btn-save-push-prefs" type="button" class="px-2.5 py-1 rounded-lg bg-emeraldDeep text-alabaster font-bold">💾 حفظ الإعدادات</button>
          </div>
        </div>
        <div id="b2-bg-push-status" class="text-[11px] text-stoneMuted font-bold"></div>
        <div id="b2-push-diag-panel" class="p-2.5 rounded-xl bg-parchment border border-sandstone text-[11px] text-ink space-y-1">
          <div class="font-bold text-emeraldDeep">📊 حالة الإشعارات:</div>
          <div id="b2-push-diag-lines" class="space-y-0.5 text-stoneMuted">جاري الفحص...</div>
        </div>
        <div class="text-[10px] text-stoneMuted leading-relaxed">
          📱 <strong>ملاحظة الأجهزة:</strong> على <strong>iPhone/iPad (iOS 16.4+)</strong> لا تعمل إشعارات الويب إلا بعد «إضافة إلى الشاشة الرئيسية». على <strong>Android</strong> قد يؤخر وضع توفير البطارية وصول الإشعارات، استثنِ Chrome من تحسين البطارية لضمان انتظامها.
        </div>
      </div>
    `;
    card.appendChild(offsetsWrap);

    offsetsWrap.querySelectorAll('[data-prayer-min-offset]').forEach(inp => {
      inp.addEventListener('change', () => {
        const pid = inp.dataset.prayerMinOffset;
        const val = Math.max(-15, Math.min(15, parseInt(inp.value || '0', 10) || 0));
        inp.value = val;
        if (root.BedayaCore?.getState) {
          const st = root.BedayaCore.getState();
          st.prayerOffsets = Object.assign({ fajr: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 }, st.prayerOffsets || {});
          st.prayerOffsets[pid] = val;
          root.BedayaCore.saveState();
          root.BedayaCore.renderAll();
          root.BedayaCore.showToast('✓ تم تحديث فرق الدقائق في المواقيت');
        }
      });
    });

    const isEmbeddedFrame = (() => { try { return window.top !== window.self; } catch (_) { return true; } })();
    const iframeWarn = document.getElementById('b2-push-iframe-warn');
    if (isEmbeddedFrame && iframeWarn) {
      iframeWarn.classList.remove('hidden');
      document.getElementById('b2-push-open-top')?.addEventListener('click', () => {
        window.open(location.href, '_blank', 'noopener');
      });
    }

    const pushBtn = document.getElementById('b2-enable-bg-push');
    const pushStatus = document.getElementById('b2-bg-push-status');
    const btnDisablePushRef = document.getElementById('b2-btn-disable-push');
    const btnTestPushRef = document.getElementById('b2-btn-test-push');
    const btnSavePrefs = document.getElementById('b2-btn-save-push-prefs');

    function getPushPrefsPayload() {
      return {
        prayer_alerts: Boolean(document.getElementById('b2-pref-prayer')?.checked),
        adhkar_morning: Boolean(document.getElementById('b2-pref-morning')?.checked),
        adhkar_evening: Boolean(document.getElementById('b2-pref-evening')?.checked),
        wird_reminder: Boolean(document.getElementById('b2-pref-wird')?.checked),
        custom_reminder_enabled: Boolean(document.getElementById('b2-pref-custom-on')?.checked),
        custom_reminder_time: document.getElementById('b2-pref-custom-time')?.value || '21:00',
        custom_reminder_text: (document.getElementById('b2-pref-custom-text')?.value || '').trim() || 'تذكير يومي: حافظ على وردك وذكرك',
        timezone: 'Africa/Cairo'
      };
    }

    let lastPushTestDiag = null;
    let lastDbPushError = '';

    async function ensurePushJwtSession() {
      if (!syncMgr.session?.access_token) {
        try {
          const cached = localStorage.getItem('bedaya_auth_session_v1');
          if (cached) {
            const parsed = JSON.parse(cached);
            if (parsed?.access_token && parsed?.user?.id) syncMgr.session = parsed;
          }
        } catch (_) {}
      }
      if (!syncMgr.session?.access_token && syncMgr.cloud?.isConfigured?.()) {
        try {
          const anon = await syncMgr.cloud.signInAnonymously();
          if (anon?.access_token) {
            syncMgr.session = anon;
            try { localStorage.setItem('bedaya_auth_session_v1', JSON.stringify(anon)); } catch (_) {}
            await syncMgr.db?.put?.(SyncMod.STORES.META, 'auth_session', anon).catch(() => {});
          }
        } catch (_) {}
      }
      return syncMgr.session;
    }

    async function resubscribeFreshPush() {
      let reg = await navigator.serviceWorker.getRegistration('./sw.js');
      if (!reg) reg = await navigator.serviceWorker.register('./sw.js');
      reg = await navigator.serviceWorker.ready;
      const oldSub = await reg?.pushManager?.getSubscription();
      if (oldSub) {
        try { await oldSub.unsubscribe(); } catch (_) {}
      }
      const b64 = CFG.VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
      const keyArr = new Uint8Array([...raw].map(c => c.charCodeAt(0)));
      return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyArr });
    }

    function applyPushPrefsToUI(prefs) {
      if (!prefs || typeof prefs !== 'object') return;
      const setChk = (id, val) => { const el = document.getElementById(id); if (el && typeof val === 'boolean') el.checked = val; };
      setChk('b2-pref-prayer', prefs.prayer_alerts);
      setChk('b2-pref-morning', prefs.adhkar_morning);
      setChk('b2-pref-evening', prefs.adhkar_evening);
      setChk('b2-pref-wird', prefs.wird_reminder);
      setChk('b2-pref-custom-on', prefs.custom_reminder_enabled);
      const tEl = document.getElementById('b2-pref-custom-time');
      if (tEl && prefs.custom_reminder_time) tEl.value = prefs.custom_reminder_time;
      const txtEl = document.getElementById('b2-pref-custom-text');
      if (txtEl && prefs.custom_reminder_text) txtEl.value = prefs.custom_reminder_text;
    }

    try {
      const savedPrefs = localStorage.getItem('bedaya_push_prefs_v1');
      if (savedPrefs) applyPushPrefsToUI(JSON.parse(savedPrefs));
    } catch (_) {}

    async function fetchDbSubscriptionRows(sess) {
      if (!sess?.access_token || !sess?.user?.id || !CFG.SUPABASE_URL) return { rows: [], error: null };
      try {
        const cols = 'endpoint,user_id,enabled,prayer_alerts,adhkar_morning,adhkar_evening,wird_reminder,custom_reminder_enabled,custom_reminder_time,custom_reminder_text';
        const r = await fetch(`${CFG.SUPABASE_URL}/rest/v1/bedaya_push_subscriptions?user_id=eq.${encodeURIComponent(sess.user.id)}&select=${cols}`, {
          headers: {
            'apikey': CFG.SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${sess.access_token}`
          }
        });
        if (!r.ok) {
          const errObj = await r.json().catch(() => ({}));
          return { rows: [], error: `HTTP ${r.status} (${errObj.code || ''}): ${errObj.message || ''}` };
        }
        const rows = await r.json().catch(() => []);
        return { rows: Array.isArray(rows) ? rows : [], error: null };
      } catch (e) {
        return { rows: [], error: String(e?.message || e) };
      }
    }

    async function upsertSubscriptionToDb(sub, allowRotate = true) {
      const sess = await ensurePushJwtSession();
      if (!sess?.access_token || !sess?.user?.id) {
        throw new Error('يلزم جلسة مصادقة صالحة (تأكد من تفعيل Anonymous Sign-in في Supabase Auth)');
      }
      const jsonSub = sub.toJSON();
      const loc = root.BedayaCore?.getState()?.location || {};
      const prefs = getPushPrefsPayload();
      const pushHeaders = {
        'apikey': CFG.SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${sess.access_token}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=representation'
      };
      const res = await fetch(`${CFG.SUPABASE_URL}/rest/v1/bedaya_push_subscriptions?on_conflict=endpoint`, {
        method: 'POST',
        headers: pushHeaders,
        body: JSON.stringify(Object.assign({
          endpoint: jsonSub.endpoint,
          user_id: sess.user.id,
          p256dh: jsonSub.keys?.p256dh || '',
          auth: jsonSub.keys?.auth || '',
          lat: loc.lat || 30.7251,
          lng: loc.lng || 31.6715,
          method: loc.method || 'egypt',
          is_egypt: loc.isEgypt !== false,
          prayer_offsets: root.BedayaCore?.getState()?.prayerOffsets || {},
          enabled: true
        }, prefs))
      });
      if (!res.ok) {
        const errBody = await res.json().catch(async () => ({ message: await res.text().catch(() => '') }));
        if (allowRotate && (res.status === 403 || res.status === 409) && CFG.VAPID_PUBLIC_KEY) {
          try {
            const freshSub = await resubscribeFreshPush();
            if (freshSub) return await upsertSubscriptionToDb(freshSub, false);
          } catch (_) {}
        }
        const detail = [errBody.code, errBody.message, errBody.details, errBody.hint].filter(Boolean).join(' | ');
        throw new Error(`HTTP ${res.status}: ${detail || 'فشل الحفظ في القاعدة'}`);
      }
      // Verify row actually exists in DB via SELECT
      const check = await fetchDbSubscriptionRows(sess);
      if (check.error) {
        throw new Error(`تم الحفظ لكن فشل التحقق: ${check.error}`);
      }
      if (!check.rows.length) {
        throw new Error('لم يُعثر على الصف بعد الحفظ (تأكد من سياسة RLS SELECT للمستخدم)');
      }
      try { localStorage.setItem('bedaya_push_prefs_v1', JSON.stringify(prefs)); } catch (_) {}
      lastDbPushError = '';
      return jsonSub.endpoint;
    }

    async function refreshBgPushUI(keepStatusText = false) {
      if (!pushBtn || !pushStatus) return;
      const diagEl = document.getElementById('b2-push-diag-lines');
      try {
        const perm = ('Notification' in window) ? Notification.permission : 'unsupported';
        const reg = ('serviceWorker' in navigator) ? await navigator.serviceWorker.getRegistration('./sw.js') : null;
        const swActive = Boolean(reg?.active);
        const swScope = reg?.scope ? new URL(reg.scope).pathname : 'غير مسجّل';
        const sub = await reg?.pushManager?.getSubscription();
        let endpointHost = 'لا يوجد';
        try { if (sub?.endpoint) endpointHost = new URL(sub.endpoint).hostname; } catch (_) {}

        const sess = await ensurePushJwtSession();
        const dbCheck = sess?.access_token ? await fetchDbSubscriptionRows(sess) : { rows: [], error: 'لا توجد جلسة JWT' };
        const dbCount = dbCheck.rows.length;
        if (dbCheck.error) lastDbPushError = dbCheck.error;
        if (dbCount > 0) {
          const matchedRow = (sub?.endpoint && dbCheck.rows.find(r => r.endpoint === sub.endpoint)) || dbCheck.rows[0];
          if (matchedRow) {
            applyPushPrefsToUI(matchedRow);
            try { localStorage.setItem('bedaya_push_prefs_v1', JSON.stringify(getPushPrefsPayload())); } catch (_) {}
          }
        }

        if (diagEl) {
          const testLine = lastPushTestDiag
            ? `stage=${lastPushTestDiag.stage || '-'}, found=${lastPushTestDiag.found ?? '-'}, pushStatus=${lastPushTestDiag.pushStatus ?? '-'}`
            : 'لم يُختبر بعد';
          diagEl.innerHTML = `
            <div>• إذن المتصفح (Notification.permission): <bdi dir="ltr" class="font-bold text-ink">${perm}</bdi></div>
            <div>• Service Worker: <bdi dir="ltr" class="font-bold text-ink">${swActive ? 'نشط' : 'غير نشط'} (${escapeHtml(swScope)})</bdi></div>
            <div>• اشتراك المتصفح: <bdi dir="ltr" class="font-bold text-ink">${sub ? 'موجود (' + escapeHtml(endpointHost) + ')' : 'غير موجود'}</bdi></div>
            <div>• صفوف القاعدة لهذا المستخدم: <bdi dir="ltr" class="font-bold ${dbCount > 0 ? 'text-emeraldDeep' : 'text-terracotta'}">${dbCount}</bdi>${dbCheck.error ? ` <span class="text-terracotta">(${escapeHtml(dbCheck.error)})</span>` : ''}</div>
            <div>• آخر نتيجة اختبار: <bdi dir="ltr" class="font-bold text-ink">${escapeHtml(testLine)}</bdi></div>
          `;
        }

        if (sub && perm === 'granted' && dbCount > 0) {
          localStorage.setItem('bedaya_bg_push_enabled_v1', '1');
          pushBtn.textContent = '✅ إشعارات الخلفية مفعّلة';
          pushBtn.className = 'px-3 py-1.5 rounded-xl bg-emeraldDeep text-alabaster text-xs font-bold ring-2 ring-goldAntique/70';
          if (!keepStatusText) pushStatus.textContent = '✅ الاشتراك نشط ومؤكد في قاعدة البيانات.';
          btnDisablePushRef?.classList.remove('hidden');
          btnTestPushRef?.classList.remove('hidden');
        } else if (sub && perm === 'granted' && dbCount === 0) {
          pushBtn.textContent = '🔄 إعادة ربط الاشتراك بالقاعدة';
          pushBtn.className = 'px-3 py-1.5 rounded-xl bg-terracotta text-alabaster text-xs font-bold';
          if (!keepStatusText) pushStatus.textContent = `⚠️ الاشتراك موجود محليًا لكنه غير محفوظ في القاعدة${lastDbPushError ? ': ' + lastDbPushError : ''}`;
          btnDisablePushRef?.classList.remove('hidden');
          btnTestPushRef?.classList.remove('hidden');
        } else {
          pushBtn.textContent = '🔔 تفعيل الإشعارات';
          pushBtn.className = 'px-3 py-1.5 rounded-xl bg-emeraldDeep text-alabaster text-xs font-bold';
          if (!keepStatusText && perm === 'denied') pushStatus.textContent = '⚠️ إذن الإشعارات مرفوض من المتصفح.';
          btnDisablePushRef?.classList.add('hidden');
          btnTestPushRef?.classList.add('hidden');
        }
      } catch (_) {}
    }
    refreshBgPushUI();

    if (pushBtn) {
      pushBtn.addEventListener('click', async () => {
        if (isEmbeddedFrame) {
          pushStatus.textContent = '⚠️ افتح التطبيق في صفحة مستقلة (خارج iframe) لتفعيل الإشعارات.';
          return;
        }
        if (!('Notification' in window) || !('serviceWorker' in navigator)) {
          pushStatus.textContent = '⚠️ المتصفح لا يدعم إشعارات الخلفية.';
          return;
        }
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          pushStatus.textContent = '⚠️ يرجى السماح بالإشعارات من إعدادات المتصفح.';
          return;
        }
        if (!CFG.VAPID_PUBLIC_KEY) {
          pushStatus.textContent = '⚠️ مفتاح VAPID_PUBLIC_KEY غير مضبوط في config.js.';
          return;
        }
        try {
          pushStatus.textContent = '⏳ جاري الاشتراك وحفظ الإعدادات...';
          let reg = await navigator.serviceWorker.getRegistration('./sw.js');
          if (!reg) reg = await navigator.serviceWorker.register('./sw.js');
          reg = await navigator.serviceWorker.ready;
          if (!reg || !reg.pushManager) {
            pushStatus.textContent = '⚠️ PushManager غير متاح (على iPhone ثبّت التطبيق على الشاشة الرئيسية أولاً).';
            return;
          }
          const b64 = CFG.VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/');
          const raw = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
          const keyArr = new Uint8Array([...raw].map(c => c.charCodeAt(0)));
          let sub = await reg.pushManager.getSubscription();
          if (sub) {
            try {
              const existingKey = sub.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
              const sameKey = existingKey && existingKey.length === keyArr.length && existingKey.every((v, i) => v === keyArr[i]);
              if (!sameKey) { await sub.unsubscribe(); sub = null; }
            } catch (_) {
              try { await sub.unsubscribe(); } catch (__) {}
              sub = null;
            }
          }
          if (!sub) {
            sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyArr });
          }
          await upsertSubscriptionToDb(sub);
          localStorage.setItem('bedaya_bg_push_enabled_v1', '1');
          await refreshBgPushUI();
        } catch (err) {
          pushStatus.textContent = `⚠️ تعذر ربط الإشعارات: ${err?.message || err}`;
        }
      });
    }

    btnSavePrefs?.addEventListener('click', async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration('./sw.js');
        const sub = await reg?.pushManager?.getSubscription();
        if (!sub) {
          pushStatus.textContent = '⚠️ فعّل الإشعارات أولاً ثم احفظ الإعدادات.';
          return;
        }
        pushStatus.textContent = '⏳ جاري حفظ تفضيلات الإشعارات...';
        await upsertSubscriptionToDb(sub);
        pushStatus.textContent = '✅ تم حفظ إعدادات الإشعارات في قاعدة البيانات.';
      } catch (err) {
        pushStatus.textContent = `⚠️ تعذر حفظ الإعدادات: ${err?.message || err}`;
      }
    });

    btnTestPushRef?.addEventListener('click', async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration('./sw.js');
        let sub = await reg?.pushManager?.getSubscription();
        if (!sub) {
          pushStatus.textContent = '⚠️ لا يوجد اشتراك نشط لاختباره.';
          return;
        }
        const sess = await ensurePushJwtSession();
        if (!sess?.access_token) {
          pushStatus.textContent = '⚠️ تعذر الحصول على جلسة مصادقة صالحة.';
          return;
        }
        pushStatus.textContent = '⏳ جاري إرسال إشعار تجريبي من الخلفية...';
        const callTest = async () => {
          const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/send-prayer-push`, {
            method: 'POST',
            headers: {
              'apikey': CFG.SUPABASE_ANON_KEY,
              'Authorization': `Bearer ${sess.access_token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ action: 'test_push' })
          });
          const d = await r.json().catch(() => ({}));
          lastPushTestDiag = {
            stage: d.stage || (r.ok ? 'send' : 'error'),
            found: d.found ?? 0,
            pushStatus: d.pushStatus ?? r.status
          };
          return { ok: r.ok && d.ok, status: r.status, data: d };
        };
        let out = await callTest();
        if (!out.ok && (out.data?.stage === 'lookup' || out.status === 404)) {
          pushStatus.textContent = '⏳ الاشتراك غير موجود بالقاعدة — جاري الحفظ والمحاولة مرة أخرى...';
          await upsertSubscriptionToDb(sub, true);
          out = await callTest();
        }
        await refreshBgPushUI(true);
        if (!out.ok) {
          throw new Error(`[${lastPushTestDiag?.stage || 'err'}] ${out.data?.error || `HTTP ${out.status}`}`);
        }
        pushStatus.textContent = `✅ تم إرسال الإشعار التجريبي بنجاح (stage=${out.data.stage}, found=${out.data.found}, pushStatus=${out.data.pushStatus})!`;
      } catch (err) {
        pushStatus.textContent = `⚠️ فشل الإشعار التجريبي: ${err?.message || err}`;
        await refreshBgPushUI(true);
      }
    });

    const btnDisablePush = document.getElementById('b2-btn-disable-push');
    if (btnDisablePush && pushStatus) {
      btnDisablePush.addEventListener('click', async () => {
        try {
          if ('serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration('./sw.js');
            const sub = await reg?.pushManager?.getSubscription();
            if (sub) {
              const endpoint = sub.endpoint;
              await sub.unsubscribe();
              const sess = await ensurePushJwtSession();
              if (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && endpoint && sess?.access_token) {
                await fetch(`${CFG.SUPABASE_URL}/rest/v1/bedaya_push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, {
                  method: 'PATCH',
                  headers: {
                    'apikey': CFG.SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${sess.access_token}`,
                    'Content-Type': 'application/json'
                  },
                  body: JSON.stringify({ enabled: false })
                }).catch(() => {});
              }
            }
          }
          localStorage.removeItem('bedaya_bg_push_enabled_v1');
          await refreshBgPushUI();
          pushStatus.textContent = '🔕 تم إيقاف إشعارات الخلفية وإلغاء الاشتراك.';
        } catch (e) {
          pushStatus.textContent = `⚠️ تعذر إيقاف الاشتراك: ${e.message}`;
        }
      });
    }

    // Hook existing header "تجربة الصوت" button to loud alert too
    const hdrSound = document.getElementById('btnTestChime') || document.getElementById('btnTestSound');
    if (hdrSound) {
      hdrSound.addEventListener('click', () => playLoudAlert('adhan'));
    }
  }

  function enhanceSpiritualTab() {
    const tab = document.getElementById('tab-spiritual');
    if (!tab || document.getElementById('b2-mushaf-section')) return;

    const section = document.createElement('div');
    section.id = 'b2-mushaf-section';
    section.className = 'space-y-4';
    section.innerHTML = `
      <div id="b2-spiritual-subnav" class="grid grid-cols-3 gap-2 p-1.5 rounded-2xl bg-alabaster border border-sandstone shadow-sm">
        <button type="button" data-sp-view="mushaf" class="px-2.5 py-2 rounded-xl text-xs font-extrabold bg-emeraldDeep text-alabaster transition">📖 المصحف</button>
        <button type="button" data-sp-view="khatma" class="px-2.5 py-2 rounded-xl text-xs font-extrabold bg-parchment text-ink border border-sandstone transition">🗓️ خطط الختمة</button>
        <button type="button" data-sp-view="recitation" class="px-2.5 py-2 rounded-xl text-xs font-extrabold bg-parchment text-ink border border-sandstone transition">🎯 التسميع</button>
      </div>
      <div id="b2-mushaf-card" class="p-4 rounded-2xl bg-alabaster border border-sandstone shadow-sm space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-extrabold text-emeraldDeep text-lg">📖 المصحف الشريف والورد والختمات</h3>
          <div class="flex flex-wrap gap-2">
            <button id="b2-load-mushaf" type="button" class="px-3 py-1.5 rounded-xl bg-emeraldDeep text-alabaster text-xs font-bold">تحميل / فتح المصحف</button>
            <button id="b2-continue-read" type="button" class="px-3 py-1.5 rounded-xl bg-amber-700 text-white text-xs font-bold">استكمال من آخر موضع</button>
          </div>
        </div>
        <div id="b2-wird-summary" class="p-3 rounded-xl bg-parchment border border-sandstone text-ink text-xs flex flex-wrap items-center justify-between gap-2"></div>
        <div id="b2-mushaf-status" class="text-xs font-semibold text-stoneMuted"></div>
        <div id="b2-mushaf-controls" class="hidden flex-wrap items-center gap-2">
          <input id="b2-surah-search" type="search" placeholder="ابحث عن سورة بالاسم أو الرقم..." class="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-sandstone bg-alabaster text-ink text-sm" />
          <select id="b2-reciter-select" class="px-3 py-2 rounded-xl border border-sandstone bg-alabaster text-ink text-xs font-bold">
            <option value="Alafasy_128kbps">مشاري العفاسي</option>
            <option value="Husary_128kbps">محمود خليل الحصري</option>
            <option value="Minshawy_Murattal_128kbps">محمد صديق المنشاوي</option>
          </select>
          <div class="flex items-center gap-1 shrink-0">
            <button id="b2-qfont-dec" type="button" class="px-2.5 py-1.5 rounded-lg bg-parchment border border-sandstone text-ink text-xs font-bold shrink-0">أ-</button>
            <button id="b2-qfont-rst" type="button" class="px-2.5 py-1.5 rounded-lg bg-parchment border border-sandstone text-ink text-xs font-bold shrink-0">أ</button>
            <button id="b2-qfont-inc" type="button" class="px-2.5 py-1.5 rounded-lg bg-parchment border border-sandstone text-ink text-xs font-bold shrink-0">أ+</button>
          </div>
        </div>
        <div id="b2-surah-grid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2 max-h-60 overflow-y-auto"></div>
        <div id="b2-surah-reader" class="hidden p-4 rounded-2xl bg-parchment border border-sandstone text-ink space-y-3"></div>
      </div>
    `;
    tab.prepend(section);

    document.getElementById('b2-load-mushaf').onclick = () => loadAndVerifyMushaf();
    document.getElementById('b2-continue-read').onclick = async () => {
      await loadAndVerifyMushaf();
      const last = syncMgr.localState?.quran?.lastRead;
      if (last?.surah) openSurah(last.surah);
    };
    document.getElementById('b2-qfont-dec').onclick = () => { quranFontScale = Math.max(85, quranFontScale - 10); renderSurahReader(); };
    document.getElementById('b2-qfont-rst').onclick = () => { quranFontScale = 100; renderSurahReader(); };
    document.getElementById('b2-qfont-inc').onclick = () => { quranFontScale = Math.min(160, quranFontScale + 10); renderSurahReader(); };
    document.getElementById('b2-surah-search').oninput = () => renderSurahGrid();

    refreshWirdSummary();
    mountKhatmaPlansAndRecitation(section);

    const switchSpiritualView = (view) => {
      const mCard = document.getElementById('b2-mushaf-card');
      const kBox = document.getElementById('b2-khatma-plans-box');
      const rBox = document.getElementById('b2-recitation-section');
      if (mCard) mCard.classList.toggle('hidden', view !== 'mushaf');
      if (kBox) kBox.classList.toggle('hidden', view !== 'khatma');
      if (rBox) rBox.classList.toggle('hidden', view !== 'recitation');
      section.querySelectorAll('[data-sp-view]').forEach(btn => {
        const active = btn.dataset.spView === view;
        btn.className = `px-2.5 py-2 rounded-xl text-xs font-extrabold transition ${
          active ? 'bg-emeraldDeep text-alabaster' : 'bg-parchment text-ink border border-sandstone'
        }`;
      });
    };

    section.querySelectorAll('[data-sp-view]').forEach(btn => {
      btn.addEventListener('click', async () => {
        switchSpiritualView(btn.dataset.spView);
        if (btn.dataset.spView === 'recitation' && !quranData) {
          await loadAndVerifyMushaf();
          document.getElementById('b2-rec-scope')?.dispatchEvent(new Event('change'));
        }
      });
    });
    switchSpiritualView('mushaf');
  }

  function mountKhatmaPlansAndRecitation(container) {
    if (!container || document.getElementById('b2-khatma-plans-box')) return;

    // A) Tiered Khatmah Plans
    const planBox = document.createElement('div');
    planBox.id = 'b2-khatma-plans-box';
    planBox.className = 'p-4 rounded-2xl bg-alabaster border border-sandstone shadow-sm space-y-3';
    container.appendChild(planBox);

    function renderKhatmaPlans() {
      const savedPlan = localStorage.getItem('bedaya_khatma_plan_v1') || 'easy';
      const plans = WirdMod.KHATMA_PLANS || {};
      const activeKhatma = (syncMgr.localState?.quran?.khatmas || []).find(k => !k.completed) || { pagesRead: 0 };
      const proj = WirdMod.getKhatmaPlanProjection ? WirdMod.getKhatmaPlanProjection(activeKhatma, savedPlan) : null;

      planBox.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-extrabold text-emeraldDeep text-base">🗓️ خطط ختم القرآن المتدرجة</h3>
          ${proj ? `<span class="text-xs font-bold text-goldDark">المتبقي: ${proj.remainingPages} صفحة (~${proj.estimatedDaysLeft} يوم)</span>` : ''}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          ${Object.values(plans).map(pl => {
            const active = pl.id === savedPlan;
            return `
              <button type="button" data-khatma-plan="${pl.id}" class="p-3 rounded-xl border text-right transition ${active ? 'bg-emeraldDeep text-alabaster border-emeraldDeep' : 'bg-parchment text-ink border-sandstone'}">
                <div class="font-bold">${escapeHtml(pl.label)}</div>
                <div class="opacity-80 mt-0.5">${escapeHtml(pl.description)}</div>
              </button>
            `;
          }).join('')}
        </div>
        ${proj ? `<div class="text-xs text-stoneMuted">📅 موعد الختمة المتوقع بهذه الخطة: <strong class="text-emeraldDeep">${proj.estimatedFinishDateKey}</strong></div>` : ''}
      `;

      planBox.querySelectorAll('[data-khatma-plan]').forEach(btn => {
        btn.addEventListener('click', () => {
          localStorage.setItem('bedaya_khatma_plan_v1', btn.dataset.khatmaPlan);
          renderKhatmaPlans();
        });
      });
    }
    renderKhatmaPlans();

    // B) Quran Recitation Section ("التسميع") with 2 clear options
    const recEngine = root.BedayaRecitationEngine;
    if (!recEngine) return;

    const recBox = document.createElement('div');
    recBox.id = 'b2-recitation-section';
    recBox.className = 'p-4 rounded-2xl bg-alabaster border border-sandstone shadow-sm space-y-3';
    container.appendChild(recBox);

    let recMode = 'silent'; // 'mic' | 'silent'
    let recScope = 'juz_amma';
    let recSurahNum = 112;
    let recFromAyah = 1;
    let recToAyah = 4;
    let currentChallenge = null;
    let targetWords = [];
    let matchedCount = 0;
    let revealedSilentCount = 0;
    let silentQuiz = null;
    let silentAyahIdx = 0;
    let speechRec = null;
    let isListening = false;
    let manualStop = false;
    let lastHeardText = '';
    let micErrorMsg = '';
    let recRestartTimer = null;
    let emptyRestartCount = 0;
    let accumulatedTranscript = '';

    function updateMicBtnUI() {
      const micBtn = document.getElementById('b2-rec-toggle-mic');
      if (!micBtn) return;
      micBtn.className = `px-3 py-1.5 rounded-xl ${isListening ? 'bg-terracotta' : 'bg-emeraldDeep'} text-alabaster text-xs font-bold`;
      if (isListening) {
        micBtn.textContent = '⏹ إيقاف المايك';
      } else if (matchedCount > 0 && matchedCount < targetWords.length) {
        micBtn.textContent = '🎙️ أكمل القراءة';
      } else {
        micBtn.textContent = '🎙️ ابدأ التسميع بالمايك';
      }
    }

    function stopMic() {
      manualStop = true;
      isListening = false;
      if (recRestartTimer) {
        clearTimeout(recRestartTimer);
        recRestartTimer = null;
      }
      if (speechRec) {
        try { speechRec.onend = null; speechRec.onresult = null; speechRec.onerror = null; } catch (_) {}
        try { speechRec.abort(); } catch (_) {}
        try { speechRec.stop(); } catch (_) {}
        speechRec = null;
      }
      updateMicBtnUI();
      renderStageOnly();
      document.getElementById('b2-rec-open-top')?.addEventListener('click', () => {
        window.open(location.href, '_blank', 'noopener');
      });
      document.getElementById('b2-copy-mic-diag')?.addEventListener('click', async () => {
        const txt = JSON.stringify(getMicDiagnostics(), null, 2);
        try {
          await navigator.clipboard.writeText(txt);
          const m = document.getElementById('b2-mic-diag-msg');
          if (m) m.textContent = '✓ تم نسخ التقرير';
        } catch (_) {
          prompt('انسخ تقرير التشخيص:', txt);
        }
      });
    }

    let lastAlignResult = null;
    let lastMicErrCode = '';
    let activeMicLang = 'ar-SA';
    let lastPermState = 'unknown';
    let standaloneMicTestResult = 'not_run';
    let standaloneMicMsg = '';
    let micEventLog = [];
    let micSessionStartMs = 0;
    let cachedAudioInputCount = null;
    let cachedUaData = null;

    try {
      navigator.mediaDevices?.enumerateDevices?.().then(devs => {
        cachedAudioInputCount = devs.filter(d => d.kind === 'audioinput').length;
      }).catch(() => {});
    } catch (_) {}
    try {
      navigator.userAgentData?.getHighEntropyValues?.(['model', 'platformVersion']).then(v => {
        cachedUaData = { model: v.model || '', platformVersion: v.platformVersion || '' };
      }).catch(() => {});
    } catch (_) {}

    function pushMicEvent(evName, detail = '') {
      const tMs = micSessionStartMs ? Math.round(performance.now() - micSessionStartMs) : 0;
      micEventLog.push(detail ? { event: evName, tMs, detail } : { event: evName, tMs });
      if (micEventLog.length > 30) micEventLog.shift();
    }

    function getSmartNotAllowedMessage() {
      let isIframe = false;
      try { isIframe = window.top !== window.self; } catch (_) { isIframe = true; }
      if (isIframe) {
        return '⚠️ الصفحة تعمل داخل إطار (iframe) يمنع المايك — افتح الصفحة مستقلة.';
      }
      if (lastPermState === 'granted') {
        if (standaloneMicTestResult === 'passed') {
          return '⚠️ الميكروفون سليم على مستوى Chrome، والمشكلة في خدمة التعرف على الكلام من Google بجهازك: افتح تطبيق Google ← الأذونات ← الميكروفون ← سماح، وتأكد من تفعيل Speech Services by Google، وجرّب الإملاء الصوتي في الكيبورد.';
        }
        if (standaloneMicTestResult === 'NotAllowedError') {
          return '⚠️ إذن Chrome على مستوى نظام Android مرفوض: افتح إعدادات الهاتف ← التطبيقات ← Chrome ← الأذونات ← الميكروفون ← سماح.';
        }
        return '⚠️ إذن الموقع ممنوح لكن خدمة الصوت في النظام أو Chrome رفضت التشغيل — اضغط «🎤 اختبار المايك المستقل» لتحديد السبب بدقة، أو استخدم التسميع الصامت.';
      }
      return '⚠️ تم رفض إذن الميكروفون — فعّل إذن المايك من إعدادات الموقع أو استخدم التسميع الصامت.';
    }

    async function runStandaloneMicTest() {
      if (!navigator.mediaDevices?.getUserMedia) {
        standaloneMicTestResult = 'unsupported';
        standaloneMicMsg = '⚠️ واجهة getUserMedia غير مدعومة في هذا المتصفح.';
        renderRecitationUI();
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
        lastPermState = 'granted';
        standaloneMicTestResult = 'passed';
        standaloneMicMsg = '✅ الميكروفون سليم على مستوى Chrome، والمشكلة في خدمة التعرف على الكلام من Google بجهازك: (1) افتح تطبيق Google ← الأذونات ← الميكروفون ← سماح، (2) تأكد من تفعيل Speech Services by Google، (3) جرّب الإملاء الصوتي من لوحة المفاتيح للتأكد.';
      } catch (err) {
        const eName = err?.name || 'error';
        standaloneMicTestResult = eName;
        if (eName === 'NotAllowedError') {
          standaloneMicMsg = '❌ إذن Chrome على مستوى النظام مرفوض: افتح إعدادات الهاتف ← التطبيقات ← Chrome ← الأذونات ← الميكروفون ← سماح.';
        } else if (eName === 'NotFoundError') {
          standaloneMicMsg = '❌ لم يتم العثور على ميكروفون متصل بهذا الجهاز.';
        } else if (eName === 'NotReadableError') {
          standaloneMicMsg = '❌ الميكروفون مشغول بتطبيق آخر (مثل مكالمة أو مسجل صوت) — أغلقه وأعد المحاولة.';
        } else {
          standaloneMicMsg = `❌ تعذر فتح المايك (${eName}).`;
        }
      }
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        cachedAudioInputCount = devs.filter(d => d.kind === 'audioinput').length;
      } catch (_) {}
      renderRecitationUI();
    }

    function getMicDiagnostics() {
      let isIframe = false;
      try { isIframe = window.top !== window.self; } catch (_) { isIframe = true; }
      let policyAllowed = 'unknown';
      try {
        if (document.permissionsPolicy?.allowsFeature) {
          policyAllowed = String(document.permissionsPolicy.allowsFeature('microphone'));
        } else if (document.featurePolicy?.allowsFeature) {
          policyAllowed = String(document.featurePolicy.allowsFeature('microphone'));
        }
      } catch (_) {}
      return {
        userAgent: navigator.userAgent,
        uaData: cachedUaData,
        isIframe,
        policyAllowsMic: policyAllowed,
        isSecureContext: Boolean(window.isSecureContext),
        permState: lastPermState,
        standaloneMicTest: standaloneMicTestResult,
        audioInputCount: cachedAudioInputCount,
        userActivationIsActive: navigator.userActivation ? Boolean(navigator.userActivation.isActive) : null,
        hasFocus: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
        visibilityState: document.visibilityState,
        onLine: navigator.onLine,
        speechRecognitionSupported: Boolean(window.SpeechRecognition || window.webkitSpeechRecognition),
        lastErrorCode: lastMicErrCode || 'none',
        lang: activeMicLang,
        timeline: micEventLog,
        timestamp: new Date().toISOString()
      };
    }

    function renderStageOnly() {
      const stage = document.getElementById('b2-rec-stage');
      if (!stage) return;
      if (!currentChallenge) {
        stage.innerHTML = recScope === 'surah'
          ? `<p class="text-xs text-stoneMuted">اختر السورة ونطاق الآيات ثم اضغط <strong>«🎯 ابدأ التسميع المحدد»</strong> لبدء التسميع من أول آية محددة.</p>`
          : `<p class="text-xs text-stoneMuted">اضغط <strong>«🎲 تحدي عشوائي جديد»</strong> ليختار لك التطبيق آيات عشوائية وتبدأ التسميع.</p>`;
        return;
      }
      const ayahNums = currentChallenge.ayahs.map(a => a.numberInSurah);
      const rangeText = ayahNums.length > 1
        ? `${ayahNums[0]}–${ayahNums[ayahNums.length - 1]}`
        : `${ayahNums[0]}`;

      const alignStatuses = lastAlignResult?.statuses || null;
      stage.innerHTML = `
        <div class="text-xs font-bold text-goldDark">
          ${escapeHtml(formatDisplaySurahName(currentChallenge.surahName))} — الآيات <bdi dir="ltr" style="unicode-bidi:isolate">${rangeText}</bdi>
        </div>
        ${recMode === 'mic' ? `<div id="b2-rec-heard" class="text-xs ${micErrorMsg ? 'text-terracotta font-bold' : 'text-stoneMuted'}">${micErrorMsg ? escapeHtml(micErrorMsg) : (lastHeardText ? `🎙️ ما سمعه المايك: <strong class="text-ink">${escapeHtml(lastHeardText)}</strong>` : (isListening ? '🎙️ أسمعك الآن... اقرأ الآية بصوت واضح' : '🎙️ اضغط «ابدأ التسميع بالمايك» واقرأ بصوت واضح...'))}</div>` : ''}
        <div id="b2-rec-words" class="font-sacred text-xl leading-loose flex flex-wrap gap-1.5" dir="rtl">
          ${targetWords.map((w, idx) => {
            if (recMode === 'mic') {
              const st = alignStatuses ? alignStatuses[idx] : (idx < matchedCount ? 'confirmed' : 'missing');
              if (st === 'confirmed') {
                return `<span class="px-1.5 py-0.5 rounded bg-emeraldDeep/15 text-emeraldDeep font-bold">✔ ${escapeHtml(w.raw)}</span>`;
              }
              if (st === 'uncertain') {
                return `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-goldDark font-bold">⚠ ${escapeHtml(w.raw)}</span>`;
              }
              if (idx < matchedCount) {
                return `<span class="px-1.5 py-0.5 rounded bg-emeraldDeep/15 text-emeraldDeep font-bold">✔ ${escapeHtml(w.raw)}</span>`;
              }
              return `<span class="px-1.5 py-0.5 rounded bg-sandstone/40 text-transparent select-none">${escapeHtml(w.raw)}</span>`;
            }
            const shown = idx < revealedSilentCount;
            return `<span class="px-1.5 py-0.5 rounded ${shown ? 'bg-emeraldDeep/15 text-emeraldDeep font-bold' : 'bg-sandstone/40 text-transparent select-none'}">${escapeHtml(w.raw)}</span>`;
          }).join('')}
        </div>
        ${recMode === 'mic' && lastAlignResult ? `
          <div class="p-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${lastAlignResult.passed ? 'bg-emeraldSoft border-emeraldMid/40 text-emeraldDeep' : 'bg-parchment border-sandstone text-ink'}">
            <div>
              ${lastAlignResult.passed
                ? `🎉 <strong>نجاح التسميع!</strong> (<bdi dir="ltr">${lastAlignResult.pct}%</bdi> مؤكدة ✔)`
                : `مؤكدة ✔: <bdi dir="ltr">${lastAlignResult.confirmedCount}</bdi> • غير مؤكدة ⚠: <bdi dir="ltr">${lastAlignResult.uncertainCount}</bdi> • ناقصة ✗: <bdi dir="ltr">${lastAlignResult.missingCount}</bdi>`}
            </div>
            ${!lastAlignResult.passed ? `<button id="b2-switch-silent-fast" type="button" class="px-2.5 py-1 rounded-lg bg-emeraldDeep text-alabaster font-bold">انتقل للتسميع الصامت</button>` : ''}
          </div>
        ` : ''}
        ${recMode === 'silent' && silentQuiz ? `
          <div class="pt-3 border-t border-sandstone space-y-2">
            <div class="text-xs font-bold text-emeraldDeep">✍️ أكمل الكلمة التالية:</div>
            <div id="b2-silent-prompt" class="font-sacred text-base text-ink">${escapeHtml(silentQuiz.promptText)}</div>
            <div class="grid grid-cols-2 gap-2">
              ${silentQuiz.options.map(opt => `
                <button type="button" data-silent-opt="${escapeHtml(opt)}" class="px-3 py-2 rounded-xl bg-alabaster border border-sandstone text-sm font-sacred text-ink hover:border-emeraldDeep transition">${escapeHtml(opt)}</button>
              `).join('')}
            </div>
            <div id="b2-silent-quiz-msg" class="text-xs font-bold"></div>
          </div>
        ` : ''}
      `;

      document.getElementById('b2-switch-silent-fast')?.addEventListener('click', () => {
        stopMic();
        recMode = 'silent';
        renderRecitationUI();
      });

      if (recMode === 'silent' && silentQuiz) {
        stage.querySelectorAll('[data-silent-opt]').forEach(btn => {
          btn.onclick = () => {
            const msg = document.getElementById('b2-silent-quiz-msg');
            const promptEl = document.getElementById('b2-silent-prompt');
            if (btn.dataset.silentOpt === silentQuiz.correctWord) {
              btn.classList.add('bg-emeraldDeep', 'text-alabaster');
              if (promptEl) {
                const base = silentQuiz.promptText.replace('......', '');
                promptEl.innerHTML = `${escapeHtml(base)} <span class="px-1.5 py-0.5 rounded bg-emeraldDeep/15 text-emeraldDeep font-bold">${escapeHtml(silentQuiz.correctWord)}</span>`;
              }
              revealedSilentCount = Math.min(targetWords.length, revealedSilentCount + 1);
              const wordsBox = document.getElementById('b2-rec-words');
              if (wordsBox) {
                wordsBox.innerHTML = targetWords.map((w, idx) => {
                  const shown = idx < revealedSilentCount;
                  return `<span class="px-1.5 py-0.5 rounded ${shown ? 'bg-emeraldDeep/15 text-emeraldDeep font-bold' : 'bg-sandstone/40 text-transparent select-none'}">${escapeHtml(w.raw)}</span>`;
                }).join('');
              }
              if (revealedSilentCount < targetWords.length) {
                if (msg) msg.textContent = `✅ أحسنت! (${revealedSilentCount}/${targetWords.length})`;
                setTimeout(() => {
                  silentQuiz = recEngine.buildWordStepQuiz(targetWords, revealedSilentCount, quranData);
                  renderStageOnly();
                }, 320);
              } else {
                if (recScope === 'surah') {
                  if (msg) msg.textContent = '🎉 ما شاء الله! أتممت السورة / النطاق المحدد بالكامل.';
                  silentQuiz = null;
                  renderStageOnly();
                } else {
                  if (msg) msg.textContent = '🎉 أحسنت! أتممت المقطع كلمة بكلمة — جاري تجهيز تحدٍ جديد...';
                  setTimeout(() => { loadNewChallenge(); }, 950);
                }
              }
            } else {
              btn.classList.add('bg-terracotta', 'text-alabaster');
              if (msg) msg.textContent = `❌ الإجابة الصحيحة: ${silentQuiz.correctWord}`;
            }
          };
        });
      }
    }

    async function loadNewChallenge() {
      stopMic();
      lastHeardText = '';
      accumulatedTranscript = '';
      lastAlignResult = null;
      micErrorMsg = '';
      if (!quranData) {
        await loadAndVerifyMushaf();
      }
      if (!Array.isArray(quranData) || !quranData.length) return;
      if (recScope === 'surah') {
        const sObj = quranData.find(s => Number(s.number) === Number(recSurahNum)) || quranData[0];
        const total = sObj?.ayahs?.length || 1;
        recSurahNum = sObj.number;
        recFromAyah = Math.max(1, Math.min(total, Number(recFromAyah || 1)));
        recToAyah = Math.max(recFromAyah, Math.min(total, Number(recToAyah || total)));
        currentChallenge = recEngine.buildCustomChallenge(quranData, {
          scope: 'surah',
          surahNumber: recSurahNum,
          fromAyah: recFromAyah,
          toAyah: recToAyah
        });
      } else {
        currentChallenge = recEngine.pickRandomChallenge(quranData, { scope: recScope, ayahCount: 2 });
      }
      const combined = currentChallenge.ayahs.map(a => a.text).join(' ');
      targetWords = recEngine.tokenizeWords(combined);
      matchedCount = 0;
      revealedSilentCount = 0;
      silentAyahIdx = 0;
      silentQuiz = recEngine.buildWordStepQuiz(targetWords, 0, quranData);
      renderRecitationUI();
    }

    function startMicListening() {
      if (!currentChallenge) {
        loadNewChallenge();
        return;
      }
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR || !window.isSecureContext) {
        lastMicErrCode = !window.isSecureContext ? 'insecure-context' : 'unsupported';
        micErrorMsg = '⚠️ التعرف الصوتي غير مدعوم في هذا المتصفح أو السياق؛ استخدم Google Chrome أو التسميع الصامت.';
        renderStageOnly();
        return;
      }
      if (recRestartTimer) {
        clearTimeout(recRestartTimer);
        recRestartTimer = null;
      }
      // Abort any previous SpeechRecognition instance before starting a new one
      if (speechRec) {
        try { speechRec.onend = null; speechRec.onresult = null; speechRec.onerror = null; } catch (_) {}
        try { speechRec.abort(); } catch (_) {}
        speechRec = null;
      }

      try {
        navigator.permissions?.query?.({ name: 'microphone' }).then(p => { lastPermState = p.state; }).catch(() => {});
      } catch (_) {}

      if (matchedCount >= targetWords.length) {
        accumulatedTranscript = '';
        lastHeardText = '';
        lastAlignResult = null;
        matchedCount = 0;
      }

      manualStop = false;
      isListening = true;
      micErrorMsg = '';
      lastMicErrCode = '';
      emptyRestartCount = 0;
      activeMicLang = 'ar-SA';
      micSessionStartMs = performance.now();
      micEventLog = [];

      // Create and start SpeechRecognition synchronously inside the click handler (before any DOM/async work)
      const rec = new SR();
      speechRec = rec;
      rec.lang = activeMicLang;
      rec.continuous = false;
      rec.interimResults = true;

      rec.onstart = () => pushMicEvent('start');
      rec.onaudiostart = () => pushMicEvent('audiostart');
      rec.onsoundstart = () => pushMicEvent('soundstart');
      rec.onspeechstart = () => pushMicEvent('speechstart');
      rec.onspeechend = () => pushMicEvent('speechend');
      rec.onaudioend = () => pushMicEvent('audioend');

      rec.onresult = ev => {
        emptyRestartCount = 0;
        micErrorMsg = '';
        let chunk = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          chunk += ' ' + ev.results[i][0].transcript;
        }
        const combinedHeard = (accumulatedTranscript + ' ' + chunk).trim();
        lastHeardText = combinedHeard;
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal) {
            accumulatedTranscript = (accumulatedTranscript + ' ' + ev.results[i][0].transcript).trim();
          }
        }
        if (recEngine.alignSpokenToTarget) {
          lastAlignResult = recEngine.alignSpokenToTarget(targetWords, lastHeardText);
          matchedCount = lastAlignResult.confirmedCount;
        } else {
          const res = recEngine.evaluateSpokenTranscript(targetWords, lastHeardText, matchedCount);
          matchedCount = res.matchedCount;
        }
        renderStageOnly();
      };

      rec.onerror = ev => {
        const code = ev?.error || '';
        lastMicErrCode = code;
        pushMicEvent('error', code);
        const errMap = {
          'no-speech': '⚠️ لم يُسمع صوت واضح — اضغط «أكمل القراءة» واقترب من المايك.',
          'aborted': '⏹️ تم إيقاف الاستماع.',
          'audio-capture': '⚠️ المايك مشغول أو غير متصل — تحقق من عدم وجود مكالمة جارية.',
          'network': '⚠️ يلزم اتصال إنترنت مستقر (وبدون VPN معطّل) لخدمة التعرف الصوتي.',
          'not-allowed': getSmartNotAllowedMessage(),
          'service-not-allowed': '⚠️ خدمة التعرف الصوتي في Google/Android مرفوضة أو معطّلة على هذا الجهاز — استخدم التسميع الصامت بدقة 100%.',
          'language-not-supported': '⚠️ اللغة العربية للتعرف الصوتي غير مدعومة على هذا الجهاز — استخدم التسميع الصامت.'
        };
        micErrorMsg = errMap[code] || `⚠️ خطأ غير متوقع في المايك (${code}).`;
        if (code !== 'no-speech') {
          stopMic();
        }
      };

      rec.onend = () => {
        pushMicEvent('end');
        isListening = false;
        updateMicBtnUI();
        renderStageOnly();
      };

      try {
        pushMicEvent('call_start');
        rec.start();
        updateMicBtnUI();
        renderStageOnly();
      } catch (err) {
        lastMicErrCode = err?.name || 'start-error';
        pushMicEvent('start_catch', lastMicErrCode);
        micErrorMsg = '⚠️ تعذر تشغيل المايك حالياً (ربما قيد التشغيل بالفعل).';
        stopMic();
      }
    }

    function renderRecitationUI() {
      const diag = getMicDiagnostics();
      const micBlockedByIframe = diag.isIframe || diag.policyAllowsMic === 'false';
      const micSupported = diag.speechRecognitionSupported && diag.isSecureContext && !micBlockedByIframe;
      recBox.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-extrabold text-emeraldDeep text-lg">🎯 التسميع واختبار الحفظ العشوائي</h3>
            <p class="text-xs text-stoneMuted">اختر الطريقة المناسبة لك من الخيارين:</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <select id="b2-rec-scope" class="px-2.5 py-1.5 rounded-xl border border-sandstone bg-parchment text-ink text-xs font-bold">
              <option value="juz_amma" ${recScope === 'juz_amma' ? 'selected' : ''}>عشوائي: جزء عمّ</option>
              <option value="all" ${recScope === 'all' ? 'selected' : ''}>عشوائي: المصحف كامل</option>
              <option value="surah" ${recScope === 'surah' ? 'selected' : ''}>سورة محددة</option>
            </select>
            ${recScope === 'surah' ? (() => {
              const selSurah = Array.isArray(quranData) ? (quranData.find(s => Number(s.number) === Number(recSurahNum)) || quranData[0]) : null;
              const maxA = selSurah?.ayahs?.length || 7;
              const clampedFrom = Math.max(1, Math.min(maxA, Number(recFromAyah || 1)));
              const clampedTo = Math.max(clampedFrom, Math.min(maxA, Number(recToAyah || maxA)));
              return `
                <select id="b2-rec-surah" class="px-2.5 py-1.5 rounded-xl border border-sandstone bg-parchment text-ink text-xs font-bold max-w-[165px]">
                  ${(Array.isArray(quranData) ? quranData : []).map(s => `<option value="${s.number}" ${Number(s.number) === Number(recSurahNum) ? 'selected' : ''}>${s.number}. ${escapeHtml(formatDisplaySurahName(s.name))} (${s.ayahs.length})</option>`).join('') || '<option value="112">جاري تحميل السور...</option>'}
                </select>
                <div class="flex items-center gap-1 text-xs">
                  <span class="text-stoneMuted font-bold">من</span>
                  <select id="b2-rec-from-ayah" class="px-2 py-1.5 rounded-xl border border-sandstone bg-parchment text-ink text-xs font-bold">
                    ${Array.from({ length: maxA }, (_, i) => i + 1).map(n => `<option value="${n}" ${n === clampedFrom ? 'selected' : ''}>آية ${n}</option>`).join('')}
                  </select>
                  <span class="text-stoneMuted font-bold">إلى</span>
                  <select id="b2-rec-to-ayah" class="px-2 py-1.5 rounded-xl border border-sandstone bg-parchment text-ink text-xs font-bold">
                    ${Array.from({ length: maxA }, (_, i) => i + 1).map(n => `<option value="${n}" ${n === clampedTo ? 'selected' : ''}>آية ${n}</option>`).join('')}
                  </select>
                </div>
              `;
            })() : ''}
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <button id="b2-mode-mic" type="button" class="p-3 rounded-xl border text-right transition ${recMode === 'mic' ? 'bg-emeraldDeep text-alabaster border-emeraldDeep' : 'bg-parchment text-ink border-sandstone'}">
            <div class="font-bold">🎙️ الخيار 1: التسميع بالمايك (تجريبي)</div>
            <div class="opacity-85 mt-0.5">تسمّع بصوتك ويتابع معك كلمة بكلمة.</div>
          </button>
          <button id="b2-mode-silent" type="button" class="p-3 rounded-xl border text-right transition ${recMode === 'silent' ? 'bg-emeraldDeep text-alabaster border-emeraldDeep' : 'bg-parchment text-ink border-sandstone'}">
            <div class="font-bold">🤫 الخيار 2: التسميع الصامت (بدون مايك)</div>
            <div class="opacity-85 mt-0.5">مناسب للأماكن الهادئة وبدون نت — دقة 100%.</div>
          </button>
        </div>

        ${recMode === 'mic' ? `
          <div class="p-2.5 rounded-xl bg-amber-500/10 border border-amber-600/30 text-xs text-ink space-y-1.5">
            <div>🔒 <strong>ملاحظة خصوصية:</strong> قد يرسل متصفح Chrome الصوت إلى خدمة Google للتعرف عليه فقط؛ لا يخزّن موقع «بداية» أي صوت ولا يرسله لأي جهة أخرى.</div>
            ${micBlockedByIframe ? `
              <div class="p-2 rounded-lg bg-terracotta/10 border border-terracotta/30 font-bold text-terracotta space-y-1">
                <div>⚠️ الصفحة تعمل داخل إطار (iframe) يمنع الميكروفون؛ افتح التسميع في صفحة كاملة:</div>
                <button id="b2-rec-open-top" type="button" class="px-2.5 py-1 rounded-lg bg-emeraldDeep text-alabaster text-xs">↗️ افتح التسميع في صفحة كاملة</button>
              </div>
            ` : (!diag.speechRecognitionSupported || !diag.isSecureContext) ? `
              <div class="text-terracotta font-bold">⚠️ متصفحك الحالي لا يدعم التعرف الصوتي؛ نوصي باستخدام Google Chrome على أندرويد أو التسميع الصامت.</div>
            ` : ''}
            <div class="flex flex-wrap items-center gap-2 pt-0.5">
              <button id="b2-test-mic-standalone" type="button" class="px-2.5 py-1 rounded-lg bg-emeraldDeep text-alabaster text-[11px] font-bold">🎤 اختبار المايك المستقل</button>
              <button id="b2-copy-mic-diag" type="button" class="px-2.5 py-1 rounded-lg bg-alabaster border border-sandstone text-[11px] font-bold text-ink">📋 نسخ تقرير تشخيص المايك</button>
              <span id="b2-mic-diag-msg" class="text-[11px] text-emeraldDeep font-bold"></span>
            </div>
            ${standaloneMicMsg ? `<div id="b2-standalone-mic-status" class="p-2 rounded-lg bg-parchment border border-sandstone text-[11px] font-bold text-ink">${escapeHtml(standaloneMicMsg)}</div>` : ''}
            <div class="text-[10px] text-stoneMuted">ℹ️ إذا أظهر الاختبار أن المايك سليم على Chrome ولكن التسميع لا يعمل، فالعائق من خدمة التعرف الصوتي في نظام Google بالجهاز (ولا يمكن إصلاحه من كود الموقع)؛ يمكنك الاعتماد على «التسميع الصامت» بدقة 100%.</div>
          </div>
        ` : ''}

        <div class="flex flex-wrap gap-2">
          <button id="b2-rec-new" type="button" class="px-3 py-1.5 rounded-xl bg-goldDark text-alabaster text-xs font-bold">${recScope === 'surah' ? '🎯 ابدأ التسميع المحدد' : '🎲 تحدي عشوائي جديد'}</button>
          ${recMode === 'mic' ? `
            ${micSupported ? `
              <button id="b2-rec-toggle-mic" type="button" class="px-3 py-1.5 rounded-xl ${isListening ? 'bg-terracotta' : 'bg-emeraldDeep'} text-alabaster text-xs font-bold">
                ${isListening ? '⏹ إيقاف المايك' : '🎙️ ابدأ التسميع بالمايك'}
              </button>
            ` : ''}
            <button id="b2-rec-hint" type="button" class="px-3 py-1.5 rounded-xl bg-parchment border border-sandstone text-ink text-xs font-bold">👁️ كشف كلمة</button>
          ` : `
            <button id="b2-rec-reveal-word" type="button" class="px-3 py-1.5 rounded-xl bg-emeraldDeep text-alabaster text-xs font-bold">👁️ اكشف الكلمة التالية</button>
            <button id="b2-rec-reveal-all" type="button" class="px-3 py-1.5 rounded-xl bg-parchment border border-sandstone text-ink text-xs font-bold">📖 إظهار الكل</button>
          `}
        </div>

        <div id="b2-rec-stage" class="p-4 rounded-xl bg-parchment border border-sandstone space-y-3"></div>
      `;

      renderStageOnly();

      document.getElementById('b2-test-mic-standalone')?.addEventListener('click', () => {
        runStandaloneMicTest();
      });
      document.getElementById('b2-rec-open-top')?.addEventListener('click', () => {
        window.open(location.href, '_blank', 'noopener');
      });
      document.getElementById('b2-copy-mic-diag')?.addEventListener('click', async () => {
        const txt = JSON.stringify(getMicDiagnostics(), null, 2);
        try {
          await navigator.clipboard.writeText(txt);
          const m = document.getElementById('b2-mic-diag-msg');
          if (m) m.textContent = '✓ تم نسخ التقرير';
        } catch (_) {
          prompt('انسخ تقرير التشخيص:', txt);
        }
      });

      document.getElementById('b2-rec-scope').onchange = async e => {
        recScope = e.target.value;
        if (recScope === 'surah') {
          if (!quranData) await loadAndVerifyMushaf();
          const sObj = Array.isArray(quranData) ? (quranData.find(s => Number(s.number) === Number(recSurahNum)) || quranData[0]) : null;
          if (sObj) {
            recSurahNum = sObj.number;
            recFromAyah = 1;
            recToAyah = sObj.ayahs.length;
            await loadNewChallenge();
            return;
          }
        }
        renderRecitationUI();
      };
      const surahSel = document.getElementById('b2-rec-surah');
      if (surahSel) {
        surahSel.onchange = async e => {
          recSurahNum = Number(e.target.value || 1);
          const sObj = quranData?.find(s => Number(s.number) === recSurahNum);
          recFromAyah = 1;
          recToAyah = sObj?.ayahs?.length || 1;
          await loadNewChallenge();
        };
      }
      const fromSel = document.getElementById('b2-rec-from-ayah');
      const toSel = document.getElementById('b2-rec-to-ayah');
      if (fromSel) {
        fromSel.onchange = async e => {
          recFromAyah = Number(e.target.value || 1);
          if (recToAyah < recFromAyah) recToAyah = recFromAyah;
          await loadNewChallenge();
        };
      }
      if (toSel) {
        toSel.onchange = async e => {
          recToAyah = Number(e.target.value || 1);
          if (recToAyah < recFromAyah) recFromAyah = recToAyah;
          await loadNewChallenge();
        };
      }
      document.getElementById('b2-mode-mic').onclick = () => {
        stopMic();
        micErrorMsg = '';
        lastHeardText = '';
        recMode = 'mic';
        renderRecitationUI();
      };
      document.getElementById('b2-mode-silent').onclick = () => {
        stopMic();
        micErrorMsg = '';
        lastHeardText = '';
        recMode = 'silent';
        if (currentChallenge && targetWords.length) {
          silentQuiz = revealedSilentCount < targetWords.length
            ? recEngine.buildWordStepQuiz(targetWords, revealedSilentCount, quranData)
            : null;
        }
        renderRecitationUI();
      };
      document.getElementById('b2-rec-new').onclick = () => loadNewChallenge();

      if (recMode === 'mic') {
        const hintBtn = document.getElementById('b2-rec-hint');
        if (hintBtn) hintBtn.onclick = () => {
          if (matchedCount < targetWords.length) { matchedCount++; renderStageOnly(); }
        };
        const micBtn = document.getElementById('b2-rec-toggle-mic');
        if (micBtn) micBtn.onclick = () => {
          if (isListening) { stopMic(); } else { startMicListening(); }
        };
      } else {
        const revWord = document.getElementById('b2-rec-reveal-word');
        if (revWord) revWord.onclick = () => {
          if (revealedSilentCount < targetWords.length) {
            revealedSilentCount++;
            silentQuiz = revealedSilentCount < targetWords.length
              ? recEngine.buildWordStepQuiz(targetWords, revealedSilentCount, quranData)
              : null;
            renderStageOnly();
          }
        };
        const revAll = document.getElementById('b2-rec-reveal-all');
        if (revAll) revAll.onclick = () => {
          revealedSilentCount = targetWords.length;
          silentQuiz = null;
          renderStageOnly();
        };
      }
    }

    renderRecitationUI();
  }

  function refreshWirdSummary() {
    const el = document.getElementById('b2-wird-summary');
    if (!el) return;
    const summary = WirdMod.getDailyWirdSummary(syncMgr.localState?.wird, todayKey());
    const completedCount = Object.keys(syncMgr.localState?.quran?.completedSurahs || {}).length;
    el.innerHTML = `
      <div><strong>الورد اليومي:</strong> ${summary.readVal} / ${summary.goalAmount} (${summary.pct}%) — المتبقي: ${summary.remaining}</div>
      <div><strong>السور المكتملة (❤️):</strong> ${completedCount} / 114</div>
      <button id="b2-add-wird-page" type="button" class="px-2.5 py-1 rounded-lg bg-emeraldDeep text-alabaster font-bold">+ صفحة ورد</button>
    `;
    document.getElementById('b2-add-wird-page').onclick = async () => {
      await syncMgr.enqueueOp('WIRD_PROGRESS', { date: todayKey(), pagesDelta: 1, ayahsDelta: 15 });
      refreshWirdSummary();
    };
  }

  async function loadAndVerifyMushaf() {
    const status = document.getElementById('b2-mushaf-status');
    if (quranData) { renderSurahGrid(); return; }
    status.textContent = '⏳ جاري التحقق من المصحف في الذاكرة المحلية...';
    const cached = await syncMgr.db.get(SyncMod.STORES.QURAN, 'quran_uthmani_v1');
    if (cached) {
      const check = QuranVal.validateFullQuran(cached);
      if (check.valid) {
        quranData = cached;
        status.textContent = `✅ المصحف جاهز دون إنترنت (${check.totalSurahs} سورة • ${check.totalAyahs} آية).`;
        document.getElementById('b2-mushaf-controls').classList.remove('hidden');
        document.getElementById('b2-mushaf-controls').classList.add('flex');
        renderSurahGrid();
        return;
      }
    }
    if (!navigator.onLine) {
      status.textContent = '📡 أنت غير متصل بالإنترنت، ولم يتم تحميل المصحف مسبقًا على هذا الجهاز.';
      return;
    }
    try {
      status.textContent = '⏳ جاري تنزيل النص القرآني الموثوق والتحقق من سلامة 6236 آية...';
      const res = await fetch(CFG.QURAN_API_URL || 'https://api.alquran.cloud/v1/quran/quran-uthmani');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const surahs = json?.data?.surahs;
      const check = QuranVal.validateFullQuran(surahs);
      if (!check.valid) {
        status.textContent = `❌ تم رفض البيانات القرآنية لعدم اكتمالها: ${check.error}`;
        return;
      }
      quranData = surahs;
      await syncMgr.db.put(SyncMod.STORES.QURAN, 'quran_uthmani_v1', surahs);
      status.textContent = `✅ تم التحقق والحفظ دون إنترنت (${check.totalSurahs} سورة • ${check.totalAyahs} آية).`;
      document.getElementById('b2-mushaf-controls').classList.remove('hidden');
      document.getElementById('b2-mushaf-controls').classList.add('flex');
      renderSurahGrid();
    } catch (e) {
      status.textContent = `❌ تعذر تحميل المصحف: ${e.message}`;
    }
  }

  function renderSurahGrid() {
    const grid = document.getElementById('b2-surah-grid');
    if (!grid || !quranData) return;
    const q = (document.getElementById('b2-surah-search')?.value || '').trim();
    const list = quranData.filter(s => !q || s.name.includes(q) || formatDisplaySurahName(s.name).includes(q) || String(s.number) === q);
    grid.innerHTML = list.map(s => {
      const done = WirdMod.isSurahCompleted(syncMgr.localState?.quran, s.number);
      return `
        <button type="button" data-open-surah="${s.number}"
          class="p-2 rounded-xl border text-right text-xs transition ${activeSurahNum === s.number ? 'bg-emeraldDeep text-alabaster border-emeraldDeep' : 'bg-parchment hover:bg-emeraldDeep/10 text-ink border-sandstone'}">
          <div class="flex items-center justify-between font-bold">
            <span class="font-sacred" dir="rtl">${s.number}. ${escapeHtml(formatDisplaySurahName(s.name))}</span>
            <span>${done ? '❤️' : ''}</span>
          </div>
          <div class="opacity-75 text-[10px]">${s.ayahs.length} آية</div>
        </button>
      `;
    }).join('');
    grid.querySelectorAll('[data-open-surah]').forEach(btn => {
      btn.onclick = () => openSurah(Number(btn.dataset.openSurah));
    });
  }

  function openSurah(num) {
    stopAudio();
    activeSurahNum = num;
    renderSurahGrid();
    renderSurahReader();
  }

  function stopAudio() {
    isContinuousPlay = false;
    isPaused = false;
    playingAyahNum = 0;
    if (audioEl) {
      audioEl.pause();
      audioEl.currentTime = 0;
    }
    updateAudioControlsUI();
  }

  function playAyahAudio(surahNum, ayahNumInSurah, continuous = false) {
    const surah = quranData?.find(s => s.number === surahNum);
    if (!surah) return;
    isContinuousPlay = continuous;
    isPaused = false;
    playingAyahNum = ayahNumInSurah;

    const reciter = document.getElementById('b2-reciter-select')?.value || CFG.DEFAULT_RECITER || 'Alafasy_128kbps';
    const sPad = String(surahNum).padStart(3, '0');
    const aPad = String(ayahNumInSurah).padStart(3, '0');
    const url = `${CFG.EVERYAYAH_BASE || 'https://everyayah.com/data'}/${reciter}/${sPad}${aPad}.mp3`;

    if (!audioEl) audioEl = new Audio();
    audioEl.onended = () => {
      if (isContinuousPlay && playingAyahNum < surah.ayahs.length) {
        playAyahAudio(surahNum, playingAyahNum + 1, true);
      } else {
        stopAudio();
      }
    };
    audioEl.src = url;
    audioEl.play().catch(() => {});
    updateAudioControlsUI();
  }

  function updateAudioControlsUI() {
    const box = document.getElementById('b2-surah-reader');
    if (!box) return;
    box.querySelectorAll('[data-ayah-num]').forEach(el => {
      const n = Number(el.dataset.ayahNum);
      if (n === playingAyahNum && playingAyahNum > 0) {
        el.classList.add('bg-amber-200', 'ring-1', 'ring-amber-600');
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } else {
        el.classList.remove('bg-amber-200', 'ring-1', 'ring-amber-600');
      }
    });
    const status = document.getElementById('b2-audio-state');
    if (status) {
      if (playingAyahNum > 0) {
        status.textContent = isPaused
          ? `⏸ متوقف مؤقتًا عند الآية ${playingAyahNum}`
          : `🔊 جاري التلاوة: الآية ${playingAyahNum}${isContinuousPlay ? ' (تشغيل متواصل)' : ''}`;
      } else {
        status.textContent = 'اضغط على أي آية لقراءتها، أو اضغط «تشغيل السورة كاملة».';
      }
    }
  }

  function renderSurahReader() {
    const box = document.getElementById('b2-surah-reader');
    if (!box || !quranData) return;
    const surah = quranData.find(s => s.number === activeSurahNum);
    if (!surah) return;
    box.classList.remove('hidden');
    const done = WirdMod.isSurahCompleted(syncMgr.localState?.quran, surah.number);
    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-sandstone pb-2">
        <div class="font-extrabold text-base text-emeraldDeep font-sacred" dir="rtl">${escapeHtml(formatDisplaySurahName(surah.name))} <span class="text-xs font-sans text-stoneMuted font-bold">(${surah.ayahs.length} آية كاملة)</span> ${done ? '❤️' : ''}</div>
        <div class="flex flex-wrap gap-1.5">
          <button id="b2-mushaf-fav-surah" type="button" class="px-2.5 py-1.5 rounded-lg bg-parchment border border-sandstone text-xs font-bold">${root.BedayaFavs?.isFav(`surah_${surah.number}`) ? '⭐ بالمفضلة' : '☆ للمفضلة'}</button>
          ${done
            ? `<button id="b2-unmark-surah-done" type="button" class="px-3 py-1.5 rounded-lg bg-stone-600 text-white text-xs font-bold">↩️ تراجع عن الإتمام</button>`
            : `<button id="b2-mark-surah-done" type="button" class="px-3 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-bold">❤️ إتمام السورة</button>`
          }
          <button id="b2-play-continuous" type="button" class="px-3 py-1.5 rounded-lg bg-emeraldDeep text-alabaster text-xs font-bold">▶ تشغيل السورة كاملة</button>
          <button id="b2-pause-audio" type="button" class="px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs font-bold">⏸ إيقاف مؤقت</button>
          <button id="b2-stop-audio" type="button" class="px-3 py-1.5 rounded-lg bg-stone-700 text-white text-xs font-bold">⏹ إيقاف</button>
        </div>
      </div>
      <div id="b2-audio-state" class="text-xs font-semibold text-goldDark">اضغط على أي آية لقراءتها، أو اضغط «تشغيل السورة كاملة».</div>
      <div style="font-size:${quranFontScale}%; font-family:'Amiri',serif; line-height:2.3" class="text-right space-y-2 max-h-[65vh] overflow-y-auto pl-2">
        ${surah.ayahs.map(a => `
          <span class="inline hover:bg-amber-200/50 rounded px-1 cursor-pointer transition" data-ayah-num="${a.numberInSurah}">
            ${escapeHtml(a.text)} <span class="text-xs font-sans text-goldDark font-bold">﴿${a.numberInSurah}﴾</span>
          </span>
        `).join(' ')}
      </div>
    `;

    const btnFavSurah = document.getElementById('b2-mushaf-fav-surah');
    if (btnFavSurah && root.BedayaFavs) {
      btnFavSurah.onclick = () => {
        const fullText = surah.ayahs.map(a => `${a.text} ﴿${a.numberInSurah}﴾`).join(' ');
        root.BedayaFavs.toggleFavItem({
          id: `surah_${surah.number}`,
          title: formatDisplaySurahName(surah.name),
          text: fullText,
          target: 1,
          source: `القرآن الكريم • ${surah.ayahs.length} آية`
        });
        renderSurahReader();
      };
    }
    const btnMark = document.getElementById('b2-mark-surah-done');
    if (btnMark) {
      btnMark.onclick = async () => {
        await syncMgr.enqueueOp('QURAN_SURAH_COMPLETED', { surahNumber: surah.number });
        renderSurahGrid();
        renderSurahReader();
        refreshWirdSummary();
      };
    }
    const btnUnmark = document.getElementById('b2-unmark-surah-done');
    if (btnUnmark) {
      btnUnmark.onclick = async () => {
        await syncMgr.enqueueOp('QURAN_SURAH_UNCOMPLETED', { surahNumber: surah.number });
        renderSurahGrid();
        renderSurahReader();
        refreshWirdSummary();
      };
    }

    document.getElementById('b2-play-continuous').onclick = () => {
      const startAyah = playingAyahNum > 0 ? playingAyahNum : 1;
      playAyahAudio(surah.number, startAyah, true);
    };
    document.getElementById('b2-pause-audio').onclick = () => {
      if (!audioEl || !playingAyahNum) return;
      if (audioEl.paused) {
        isPaused = false;
        audioEl.play().catch(() => {});
      } else {
        isPaused = true;
        audioEl.pause();
      }
      updateAudioControlsUI();
    };
    document.getElementById('b2-stop-audio').onclick = () => stopAudio();

    box.querySelectorAll('[data-ayah-num]').forEach(el => {
      el.onclick = async () => {
        const aNum = Number(el.dataset.ayahNum);
        playAyahAudio(surah.number, aNum, false);
        const nextState = MergeMod.mergeFullState(syncMgr.localState, {
          quran: { lastRead: { surah: surah.number, ayah: aNum, updatedAt: new Date().toISOString() } }
        }, []);
        await syncMgr.saveLocalState(nextState);
      };
    });
    updateAudioControlsUI();
  }

  function syncLegacyIntoLocalState() {
    const legacy = safeReadLegacy();
    if (legacy && typeof legacy === 'object' && Object.keys(legacy).length > 0) {
      syncMgr.localState = MergeMod.mergeFullState(legacy, syncMgr.localState, []);
    }
  }

  function applyMergedToLegacy(merged) {
    if (!merged || typeof merged !== 'object') return;
    try {
      const current = safeReadLegacy();
      const updated = Object.assign({}, current, {
        days: merged.days || current.days || {},
        tasbih: merged.tasbih || current.tasbih || {},
        habits: merged.habits || current.habits || {},
        qada: merged.qada || current.qada || {},
        wird: merged.wird || current.wird || {},
        adhkar: merged.adhkar || current.adhkar || {}
      });
      if (merged.tasbihLifetime != null && updated.tasbih) {
        updated.tasbih.lifetimeTotal = Math.max(Number(updated.tasbih.lifetimeTotal || 0), Number(merged.tasbihLifetime || 0));
      }
      localStorage.setItem('mihrab_os_v1', JSON.stringify(updated));
    } catch (_) {}
  }

  const _origSyncNow = syncMgr.syncNow.bind(syncMgr);
  syncMgr.syncNow = async function () {
    syncLegacyIntoLocalState();
    const res = await _origSyncNow();
    if (res && res.ok && res.merged) {
      applyMergedToLegacy(res.merged);
    }
    return res;
  };

  root.addEventListener('DOMContentLoaded', async () => {
    injectHeaderControls();
    syncMgr.subscribe(renderSyncPill);
    await syncMgr.init(safeReadLegacy());
    enhanceAdhkarTab();
    enhancePrayerAlertsTab();
    enhanceSpiritualTab();

    // Watch legacy saves so prayers/tasbih/habits sync automatically
    let _lastLegacySig = localStorage.getItem('mihrab_os_v1') || '';
    setInterval(() => {
      const cur = localStorage.getItem('mihrab_os_v1') || '';
      if (cur && cur !== _lastLegacySig) {
        _lastLegacySig = cur;
        syncLegacyIntoLocalState();
        syncMgr.saveLocalState(syncMgr.localState).catch(() => {});
      }
    }, 3000);

    root.addEventListener('online', () => syncMgr.syncNow());
    root.addEventListener('offline', () => {
      syncMgr.syncStatus = 'offline';
      renderSyncPill(syncMgr.getStatusSnapshot());
    });
  });

  root.BedayaV2 = { syncMgr, playLoudAlert };

  // =========================================================================
  // KNOWLEDGE BANK CONTROLLER (بنك المعلومات)
  // =========================================================================
  (function initKnowledgeBank() {
    const listEl = document.getElementById('kbResultsList');
    const pillsEl = document.getElementById('kbCategoryPills');
    const searchEl = document.getElementById('kbSearchInput');
    const dailyEl = document.getElementById('kbDailyText');
    const statsEl = document.getElementById('kbStatsBar');
    if (!listEl || !pillsEl || !searchEl) return;

    let kbItems = [];
    let activeCat = 'الكل';

    function stripTashkeel(str) {
      return String(str || '')
        .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
        .replace(/[\u0622\u0623\u0625\u0671]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .toLowerCase();
    }

    function getFavorites() {
      const st = root.BedayaCore?.getState?.();
      return Array.isArray(st?.knowledgeFavorites) ? st.knowledgeFavorites : [];
    }

    function toggleFavorite(id) {
      const st = root.BedayaCore?.getState?.();
      if (!st) return;
      if (!Array.isArray(st.knowledgeFavorites)) st.knowledgeFavorites = [];
      const idx = st.knowledgeFavorites.indexOf(id);
      if (idx >= 0) st.knowledgeFavorites.splice(idx, 1);
      else st.knowledgeFavorites.push(id);
      root.BedayaCore.saveState();
      renderKnowledge();
    }

    function statusBadgeClass(st) {
      if (st === 'متفق عليه') return 'bg-emeraldSoft text-emeraldDeep border-emeraldMid/40';
      if (st === 'مشهور') return 'bg-amber-500/15 text-goldDark border-goldAntique/40';
      if (st === 'مختلف فيه') return 'bg-parchment text-ink border-sandstone';
      return 'bg-terracotta/10 text-terracotta border-terracotta/30';
    }

    function renderDailyCard() {
      if (!dailyEl || kbItems.length === 0) return;
      const dayKey = root.BedayaCore?.getTodayKey?.() || '2026-12-12';
      let hash = 0;
      for (let i = 0; i < dayKey.length; i++) hash = ((hash << 5) - hash + dayKey.charCodeAt(i)) | 0;
      const item = kbItems[Math.abs(hash) % kbItems.length];
      dailyEl.innerHTML = `<span class="font-bold text-emeraldDeep">[${escapeHtml(item.category)}]</span> ${escapeHtml(item.text)}`;
    }

    function renderKnowledge() {
      const favs = new Set(getFavorites());
      const cats = ['الكل', 'عقيدة', 'قرآن وعلومه', 'سيرة', 'عبادات وطهارة', 'صحابة وتاريخ', 'أحكام وآداب', '⭐ المفضلة'];

      pillsEl.innerHTML = cats.map(c => {
        const active = c === activeCat;
        return `<button type="button" data-kb-cat="${escapeHtml(c)}" class="px-3 py-1.5 rounded-xl border transition ${active ? 'bg-emeraldDeep text-alabaster border-emeraldDeep' : 'bg-parchment text-ink border-sandstone hover:bg-emeraldSoft'}">${escapeHtml(c)}</button>`;
      }).join('');

      pillsEl.querySelectorAll('[data-kb-cat]').forEach(btn => {
        btn.onclick = () => { activeCat = btn.dataset.kbCat; renderKnowledge(); };
      });

      const q = stripTashkeel(searchEl.value.trim());
      const filtered = kbItems.filter(item => {
        if (activeCat === '⭐ المفضلة' && !favs.has(item.id)) return false;
        if (activeCat !== 'الكل' && activeCat !== '⭐ المفضلة' && item.category !== activeCat) return false;
        if (q && !stripTashkeel(item.text).includes(q) && !stripTashkeel(item.category).includes(q)) return false;
        return true;
      });

      if (statsEl) {
        statsEl.innerHTML = `المعروض: <bdi dir="ltr">${filtered.length}</bdi> من <bdi dir="ltr">${kbItems.length}</bdi> معلومة • المفضلة: <bdi dir="ltr">${favs.size}</bdi>`;
      }

      if (filtered.length === 0) {
        listEl.innerHTML = '<div class="p-4 rounded-xl bg-parchment border border-sandstone text-xs text-stoneMuted">لا توجد نتائج مطابقة لبحثك.</div>';
        return;
      }

      listEl.innerHTML = filtered.map(item => {
        const isFav = favs.has(item.id);
        const srcTxt = (item.sources || []).map(s => s.ref).join(' • ');
        return `
          <div class="p-4 rounded-xl bg-parchment border border-sandstone space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span class="px-2 py-0.5 rounded-full bg-alabaster border border-sandstone font-bold text-emeraldDeep">${escapeHtml(item.category)}</span>
                <span class="px-2 py-0.5 rounded-full border font-bold ${statusBadgeClass(item.status)}">${escapeHtml(item.status)}</span>
                <span class="text-stoneMuted" dir="ltr">#${escapeHtml(item.id)}</span>
              </div>
              <button type="button" data-kb-fav="${escapeHtml(item.id)}" class="px-2 py-0.5 rounded-lg border text-xs font-bold ${isFav ? 'bg-goldAntique text-alabaster border-goldAntique' : 'bg-alabaster text-stoneMuted border-sandstone'}">${isFav ? '⭐ محفوظة' : '☆ حفظ'}</button>
            </div>
            <p class="text-sm text-ink leading-relaxed font-medium">${escapeHtml(item.text)}</p>
            ${item.note ? `<div class="text-xs text-goldDark bg-alabaster/80 px-2.5 py-1.5 rounded-lg border border-sandstone/70">ℹ️ ${escapeHtml(item.note)}</div>` : ''}
            ${srcTxt ? `<div class="text-[11px] text-stoneMuted">المصدر: ${escapeHtml(srcTxt)}</div>` : ''}
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('[data-kb-fav]').forEach(btn => {
        btn.onclick = () => toggleFavorite(btn.dataset.kbFav);
      });
    }

    searchEl.addEventListener('input', renderKnowledge);

    fetch('./knowledge.json?v=24')
      .then(r => r.json())
      .then(data => {
        kbItems = Array.isArray(data) ? data : [];
        renderDailyCard();
        renderKnowledge();
      })
      .catch(() => {
        listEl.innerHTML = '<div class="p-4 rounded-xl bg-parchment border border-sandstone text-xs text-terracotta">تعذر تحميل ملف المعلومات (knowledge.json).</div>';
      });
  })();

}(typeof globalThis !== 'undefined' ? globalThis : this));
