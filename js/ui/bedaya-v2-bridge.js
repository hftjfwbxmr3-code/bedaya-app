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
    const soundBtn = document.getElementById('btnTestSound') || document.querySelector('header button');
    const targetRow = soundBtn ? soundBtn.parentElement : document.querySelector('header');

    const pill = document.createElement('button');
    pill.id = 'bedaya-sync-pill';
    pill.type = 'button';
    pill.title = 'الحساب والمزامنة والنسخ الاحتياطي';
    pill.className = 'px-2.5 py-1.5 rounded-xl text-xs font-bold border bg-white/15 border-white/25 text-white cursor-pointer shrink-0';
    pill.textContent = '💾 حفظ محلي';
    pill.addEventListener('click', openSyncBackupModal);

    if (targetRow) {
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
        <div class="bg-[#F7F3EA] text-[#1F2937] rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto" dir="rtl">
          <div class="flex items-center justify-between border-b border-amber-900/15 pb-3">
            <h3 class="text-lg font-extrabold text-[#1B4332]">☁️ الحساب والمزامنة والنسخ الاحتياطي</h3>
            <button type="button" id="b2-close-sync-modal" class="px-2.5 py-1 rounded-lg bg-black/10 font-bold">✕</button>
          </div>
          <div id="b2-sync-status-box" class="p-3 rounded-xl bg-white/80 border border-amber-900/10 text-sm space-y-1"></div>
          <div class="p-3.5 rounded-xl bg-white/90 border border-amber-900/15 space-y-2.5">
            <div class="font-extrabold text-sm text-[#1B4332]">حفظ تقدمك على السحابة (لفتحه من أي موبايل تاني)</div>
            <p class="text-xs text-stone-600 leading-relaxed">
              تقدمك بيتحفظ تلقائيًا كزائر على جهازك بدون تسجيل. لو حابب تربطه بحساب دائم:
              اكتب <strong>أي إيميل حقيقي ليك</strong> واختر <strong>كلمة مرور جديدة خاصة بتطبيق بداية</strong> (6 أحرف فأكثر).
            </p>
            <input id="b2-auth-email" type="email" placeholder="البريد الإلكتروني (مثال: name@gmail.com)" class="w-full px-3 py-2 rounded-lg border text-sm bg-white" />
            <input id="b2-auth-pass" type="password" placeholder="كلمة مرور جديدة للتطبيق (6 أحرف فأكثر)" class="w-full px-3 py-2 rounded-lg border text-sm bg-white" />
            <div class="flex flex-wrap gap-2">
              <button id="b2-btn-link" type="button" class="px-3 py-2 rounded-lg bg-[#1B4332] text-white text-xs font-bold">🆕 إنشاء حساب جديد وحفظ تقدمي</button>
              <button id="b2-btn-signin" type="button" class="px-3 py-2 rounded-lg bg-amber-700 text-white text-xs font-bold">🔑 تسجيل الدخول (عندي حساب)</button>
              <button id="b2-btn-sync-now" type="button" class="px-3 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold">🔄 مزامنة الآن</button>
            </div>
            <div id="b2-auth-msg" class="text-xs font-bold"></div>
          </div>
          <div class="p-3 rounded-xl bg-white/80 border border-amber-900/10 space-y-2">
            <div class="font-bold text-sm text-[#1B4332]">النسخ الاحتياطي اليدوي (JSON + Checksum)</div>
            <div class="flex flex-wrap gap-2">
              <button id="b2-btn-export" type="button" class="px-3 py-2 rounded-lg bg-[#1B4332] text-white text-xs font-bold">⬇️ تصدير نسخة احتياطية</button>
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
          await syncMgr.saveLocalState(merged);
          msg.textContent = '✅ تم التحقق من الملف ودمج البيانات بأمان دون تكرار!';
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
    toolbar.className = 'p-3 rounded-2xl bg-white/80 border border-amber-900/10 shadow-sm flex flex-wrap items-center justify-between gap-2';
    toolbar.innerHTML = `
      <input id="b2-adhkar-search" type="search" placeholder="🔍 ابحث في الأذكار..."
        class="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-amber-900/15 bg-white text-sm" />
      <div class="flex items-center gap-1.5 shrink-0">
        <button id="b2-adhkar-font-dec" type="button" class="px-3 py-1.5 rounded-lg bg-stone-200 font-bold text-xs shrink-0">أ-</button>
        <button id="b2-adhkar-font-rst" type="button" class="px-3 py-1.5 rounded-lg bg-stone-200 font-bold text-xs shrink-0">أ</button>
        <button id="b2-adhkar-font-inc" type="button" class="px-3 py-1.5 rounded-lg bg-stone-200 font-bold text-xs shrink-0">أ+</button>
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
      const cards = tab.querySelectorAll('[data-dhikr-card], .rounded-2xl');
      cards.forEach(c => {
        if (c.id === 'b2-adhkar-toolbar') return;
        const txt = c.textContent || '';
        c.style.display = (!q || txt.includes(q)) ? '' : 'none';
      });
    });
  }

  function enhancePrayerAlertsTab() {
    const tab = document.getElementById('tab-daily');
    if (!tab || document.getElementById('b2-iqama-card')) return;

    const card = document.createElement('div');
    card.id = 'b2-iqama-card';
    card.className = 'p-4 rounded-2xl bg-white/85 border border-amber-900/15 shadow-sm space-y-3';
    card.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="font-extrabold text-[#1B4332] text-base">🕌 تنبيهات الأذان والإقامة (صوت واضح ومرتفع)</h3>
          <p id="b2-iqama-live-status" class="text-xs text-stone-600 mt-0.5">حدد مدة الإقامة لكل صلاة، وجرّب صوت الأذان والإقامة مباشرة.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button id="b2-test-adhan" type="button" class="px-3 py-1.5 rounded-xl bg-[#1B4332] text-white text-xs font-bold">🔊 تشغيل الأذان</button>
          <button id="b2-test-iqama" type="button" class="px-3 py-1.5 rounded-xl bg-amber-700 text-white text-xs font-bold">🔔 أذان الإقامة</button>
          <button id="b2-stop-adhan" type="button" class="px-3 py-1.5 rounded-xl bg-stone-200 text-stone-800 text-xs font-bold">⏹ إيقاف الصوت</button>
        </div>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
        ${['fajr:الفجر', 'dhuhr:الظهر', 'asr:العصر', 'maghrib:المغرب', 'isha:العشاء'].map(item => {
          const [id, name] = item.split(':');
          const def = PrayerMod.DEFAULT_IQAMA_MINUTES[id];
          return `
            <div class="p-2 rounded-xl bg-[#F7F3EA] border border-amber-900/10 space-y-1">
              <div class="font-bold text-[#1B4332]">${name}</div>
              <label class="flex items-center justify-between gap-1">
                <span>الإقامة (د):</span>
                <input data-iqama-offset="${id}" type="number" min="1" max="60" value="${def}" class="w-14 px-1.5 py-0.5 rounded border bg-white text-center" />
              </label>
            </div>
          `;
        }).join('')}
      </div>
      <details class="text-xs text-stone-600 bg-amber-50/80 p-2.5 rounded-xl border border-amber-900/10">
        <summary class="font-bold cursor-pointer text-amber-900">ℹ️ قيود تنبيهات الويب</summary>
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

    // Hook existing header "تجربة الصوت" button to loud alert too
    const hdrSound = document.getElementById('btnTestSound');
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
      <div class="p-4 rounded-2xl bg-white/85 border border-amber-900/15 shadow-sm space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-extrabold text-[#1B4332] text-lg">📖 المصحف الشريف والورد والختمات</h3>
          <div class="flex flex-wrap gap-2">
            <button id="b2-load-mushaf" type="button" class="px-3 py-1.5 rounded-xl bg-[#1B4332] text-white text-xs font-bold">تحميل / فتح المصحف</button>
            <button id="b2-continue-read" type="button" class="px-3 py-1.5 rounded-xl bg-amber-700 text-white text-xs font-bold">استكمال من آخر موضع</button>
          </div>
        </div>
        <div id="b2-wird-summary" class="p-3 rounded-xl bg-[#F7F3EA] border border-amber-900/10 text-xs flex flex-wrap items-center justify-between gap-2"></div>
        <div id="b2-mushaf-status" class="text-xs font-semibold text-stone-600"></div>
        <div id="b2-mushaf-controls" class="hidden flex-wrap items-center gap-2">
          <input id="b2-surah-search" type="search" placeholder="ابحث عن سورة بالاسم أو الرقم..." class="flex-1 min-w-[180px] px-3 py-2 rounded-xl border bg-white text-sm" />
          <select id="b2-reciter-select" class="px-3 py-2 rounded-xl border bg-white text-xs font-bold">
            <option value="Alafasy_128kbps">مشاري العفاسي</option>
            <option value="Husary_128kbps">محمود خليل الحصري</option>
            <option value="Minshawy_Murattal_128kbps">محمد صديق المنشاوي</option>
          </select>
          <div class="flex items-center gap-1 shrink-0">
            <button id="b2-qfont-dec" type="button" class="px-2.5 py-1.5 rounded-lg bg-stone-200 text-xs font-bold shrink-0">أ-</button>
            <button id="b2-qfont-rst" type="button" class="px-2.5 py-1.5 rounded-lg bg-stone-200 text-xs font-bold shrink-0">أ</button>
            <button id="b2-qfont-inc" type="button" class="px-2.5 py-1.5 rounded-lg bg-stone-200 text-xs font-bold shrink-0">أ+</button>
          </div>
        </div>
        <div id="b2-surah-grid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2 max-h-60 overflow-y-auto"></div>
        <div id="b2-surah-reader" class="hidden p-4 rounded-2xl bg-[#FBF8F1] border border-amber-900/15 space-y-3"></div>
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
  }

  function refreshWirdSummary() {
    const el = document.getElementById('b2-wird-summary');
    if (!el) return;
    const summary = WirdMod.getDailyWirdSummary(syncMgr.localState?.wird, todayKey());
    const completedCount = Object.keys(syncMgr.localState?.quran?.completedSurahs || {}).length;
    el.innerHTML = `
      <div><strong>الورد اليومي:</strong> ${summary.readVal} / ${summary.goalAmount} (${summary.pct}%) — المتبقي: ${summary.remaining}</div>
      <div><strong>السور المكتملة (❤️):</strong> ${completedCount} / 114</div>
      <button id="b2-add-wird-page" type="button" class="px-2.5 py-1 rounded-lg bg-[#1B4332] text-white font-bold">+ صفحة ورد</button>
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
    const list = quranData.filter(s => !q || s.name.includes(q) || String(s.number) === q);
    grid.innerHTML = list.map(s => {
      const done = WirdMod.isSurahCompleted(syncMgr.localState?.quran, s.number);
      return `
        <button type="button" data-open-surah="${s.number}"
          class="p-2 rounded-xl border text-right text-xs transition ${activeSurahNum === s.number ? 'bg-[#1B4332] text-white border-[#1B4332]' : 'bg-[#F7F3EA] hover:bg-amber-100 border-amber-900/10'}">
          <div class="flex items-center justify-between font-bold">
            <span>${s.number}. ${escapeHtml(s.name)}</span>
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
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-amber-900/10 pb-2">
        <div class="font-extrabold text-base text-[#1B4332]">${escapeHtml(surah.name)} ${done ? '❤️' : ''}</div>
        <div class="flex flex-wrap gap-1.5">
          ${done
            ? `<button id="b2-unmark-surah-done" type="button" class="px-3 py-1.5 rounded-lg bg-stone-600 text-white text-xs font-bold">↩️ تراجع عن الإتمام</button>`
            : `<button id="b2-mark-surah-done" type="button" class="px-3 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-bold">❤️ إتمام السورة</button>`
          }
          <button id="b2-play-continuous" type="button" class="px-3 py-1.5 rounded-lg bg-[#1B4332] text-white text-xs font-bold">▶ تشغيل السورة كاملة</button>
          <button id="b2-pause-audio" type="button" class="px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs font-bold">⏸ إيقاف مؤقت</button>
          <button id="b2-stop-audio" type="button" class="px-3 py-1.5 rounded-lg bg-stone-700 text-white text-xs font-bold">⏹ إيقاف</button>
        </div>
      </div>
      <div id="b2-audio-state" class="text-xs font-semibold text-amber-900">اضغط على أي آية لقراءتها، أو اضغط «تشغيل السورة كاملة».</div>
      <div style="font-size:${quranFontScale}%; font-family:'Amiri',serif; line-height:2.3" class="text-right space-y-2 max-h-96 overflow-y-auto pl-2">
        ${surah.ayahs.map(a => `
          <span class="inline hover:bg-amber-200/50 rounded px-1 cursor-pointer transition" data-ayah-num="${a.numberInSurah}">
            ${escapeHtml(a.text)} <span class="text-xs font-sans text-amber-800 font-bold">﴿${a.numberInSurah}﴾</span>
          </span>
        `).join(' ')}
      </div>
    `;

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
}(typeof globalThis !== 'undefined' ? globalThis : this));
