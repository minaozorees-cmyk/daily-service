'use strict';
/* الخدمة اليومية v1.2 — الحسابات: Supabase Auth + جدول profiles
   - يعتمد على js/supa.js. لا يعتمد على app.js (يُحمَّل قبله).
   - الواجهة القديمة متزامنة، فنحتفظ بالمستخدم الحالي في الذاكرة وفي التخزين (آخر نسخة معروفة).
   - الحماية الحقيقية في السيرفر (RLS + دوال SQL) وليست هنا. */
const Auth = (function () {
  const KEY = 'ds_v2_auth';
  const STAGE_OPTIONS = [
    { code: 'p1', label: 'أولى ابتدائي' },
    { code: 'p2', label: 'ثانية ابتدائي' },
    { code: 'p3', label: 'ثالثة ابتدائي' },
    { code: 'p4', label: 'رابعة ابتدائي' },
    { code: 'p5', label: 'خامسة ابتدائي' },
    { code: 'p6', label: 'سادسة ابتدائي' },
    { code: 'general', label: 'عام / غير محدد' }
  ];
  const stageLabel = function (c) {
    const s = STAGE_OPTIONS.find(function (x) { return x.code === c; });
    return s ? s.label : '';
  };

  let sess = null;        // { access_token, refresh_token, expires_at (ثواني) }
  let me = null;          // المستخدم الحالي بشكل التطبيق
  let remember = true;
  let accounts = [];      // قائمة الحسابات (للمسؤول والمالك فقط)
  let refreshing = null;
  let rfFails = 0, rfNextAt = 0, rfPaused = false;   // v3.0.34: حالة قاطع تجديد التوكن
  let lastVerify = 0;
  const on = { forced: null, changed: null };

  /* ---------- التخزين ---------- */
  function clearStore() {
    try { localStorage.removeItem(KEY); } catch (e) {}
    try { sessionStorage.removeItem(KEY); } catch (e) {}
  }
  function persist() {
    clearStore();
    if (!sess || !me) return;
    const json = JSON.stringify({ sess: sess, user: me });
    try { (remember ? localStorage : sessionStorage).setItem(KEY, json); } catch (e) {}
  }
  function readStore() {
    try { const s = sessionStorage.getItem(KEY); if (s) return { data: JSON.parse(s), remember: false }; } catch (e) {}
    try { const l = localStorage.getItem(KEY); if (l) return { data: JSON.parse(l), remember: true }; } catch (e) {}
    return null;
  }
  /* بيانات النسخة التجريبية (v1.0) فيها كلمات مرور نصية — تُمسح مرة واحدة */
  function purgeLegacy() {
    ['ds_v2_accounts', 'ds_v2_session'].forEach(function (k) {
      try { localStorage.removeItem(k); } catch (e) {}
      try { sessionStorage.removeItem(k); } catch (e) {}
    });
  }
  function resetState() { sess = null; me = null; accounts = []; clearStore(); rfFails = 0; rfNextAt = 0; rfPaused = false; try { localStorage.removeItem('ds_v2_auth_failsince'); } catch (e) {} try { const b = document.getElementById('net-banner'); if (b && b.parentNode) b.parentNode.removeChild(b); } catch (e) {} }

  /* ---------- تحويلات ---------- */
  function mapProfile(p) {
    if (!p || !p.id) return null;
    return {
      id: p.id,
      name: p.full_name || '',
      email: p.email || '',
      phone: p.phone || '',
      role: p.role,
      stageCode: p.stage,
      stage: stageLabel(p.stage),
      status: p.status,
      active: p.status === 'active',
      lastLogin: p.last_login_at || null,
      createdAt: p.created_at || null,
      mustChange: !!p.must_change_password,  // v2.0.6: عليه كلمة مرور مؤقتة لم يغيّرها بعد
      installMode: p.install_mode || null,       // v3.0.32: standalone | browser (آخر بلاغ)
      installPwaAt: p.install_pwa_at || null,    // v3.0.32: آخر فتح كتطبيق مثبّت
      appVersion: p.app_version || null,         // v3.0.40: آخر نسخة بلّغ بها جهاز الحساب
      appVersionAt: p.app_version_at || null     // v3.0.40: وقت آخر بلاغ نسخة
    };
  }
  function setSession(d) {
    sess = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || (Math.floor(Date.now() / 1000) + (d.expires_in || 3600))
    };
  }
  function normalizePhone(s) {
    let t = String(s || '')
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
    t = t.replace(/[\s\-().]/g, '');
    return /^\+?[0-9]{8,15}$/.test(t) ? t : '';
  }
  function msgFor(r, fallback) {
    if (r.config) return 'لم يتم ضبط الاتصال بالخادم بعد (ملف js/config.js).';
    if (r.offline) return 'لا يوجد اتصال بالإنترنت. حاول مرة أخرى.';
    const m = String((r.error && r.error.message) || '').toLowerCase();
    const c = String((r.error && r.error.code) || '').toLowerCase();
    if (c === 'invalid_credentials' || m.indexOf('invalid login') !== -1) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
    if (c === 'user_already_exists' || m.indexOf('already registered') !== -1) return 'هذا البريد مسجّل بالفعل.';
    if (c === 'same_password' || m.indexOf('different from the old') !== -1) return 'كلمة المرور الجديدة يجب أن تختلف عن القديمة.';
    if (c === 'weak_password' || m.indexOf('password should be at least') !== -1) return 'كلمة المرور ضعيفة. استخدم 6 أحرف على الأقل.';
    if (c === 'reauthentication_needed' || m.indexOf('reauthentication') !== -1) return 'سجّل الخروج ثم ادخل من جديد، وبعدها غيّر كلمة المرور.';
    if (c === 'email_not_confirmed') return 'البريد غير مؤكَّد في إعدادات الخادم. تواصل مع المسؤول.';
    if (c === 'over_request_rate_limit' || c === 'over_email_send_rate_limit' || r.status === 429) return 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.';
    if (m.indexOf('duplicate_phone') !== -1 || (c === '23505' && m.indexOf('phone') !== -1)) return 'رقم التليفون هذا مسجّل بالفعل لحساب آخر. سجّل الدخول بحسابك الأول، أو تواصل مع المسؤول.';
    if (m.indexOf('database error') !== -1) return 'تعذّر إنشاء الحساب. راجع الاسم ورقم التليفون والمرحلة (وقد يكون الرقم مسجّلًا من قبل).';
    if (m.indexOf('forbidden') !== -1) return 'غير مصرح لك بهذا الإجراء.';
    if (m.indexOf('self_action') !== -1) return 'لا يمكنك تنفيذ هذا الإجراء على حسابك الشخصي.';
    if (m.indexOf('not_found') !== -1) return 'هذا الحساب لم يعد موجودًا.';
    if (m.indexOf('bad_input') !== -1) return 'بيانات غير صالحة.';
    if (m.indexOf('not_changed') !== -1) return 'لم تتغيّر كلمة المرور بعد. حاول مرة أخرى.';
    return fallback || 'حدث خطأ غير متوقع. حاول مرة أخرى.';
  }

  /* ---------- تجديد الجلسة ----------
     v3.0.34: قاطع دائرة (Circuit Breaker) لتجديد التوكن.
     - فشل الشبكة/المهلة لا يعني أن الجلسة انتهت: لا نُخرج المستخدم ولا نمسح الطابور؛ ننتظر 1ث ثم 2 ثم 4 ثم 8… (حد أقصى 60ث)
       وخلال الانتظار نرجع «offline» فورًا بلا أي طلب شبكة.
     - بعد 5 فشلات متتالية نتوقف عن المحاولة التلقائية حتى: حدث online أو عودة التطبيق للواجهة أو «إعادة المحاولة» اليدوية.
     - الخروج فقط لو رفض Supabase التوكن صراحة (4xx غير 429)، أو استمر الفشل المتواصل أكثر من 7 أيام (ينتهي التوكن في سوبابيز أصلًا). */
  const RF_MAX_FAILS = 5, RF_BASE_MS = 1000, RF_MAX_MS = 60000, RF_LOGOUT_MS = 7 * 24 * 3600 * 1000;
  const RF_FAIL_KEY = 'ds_v2_auth_failsince';
  function rfFailSince(set) {
    try {
      if (set === null) { localStorage.removeItem(RF_FAIL_KEY); return 0; }
      if (set) { const o = Number(localStorage.getItem(RF_FAIL_KEY)) || 0; if (!o) localStorage.setItem(RF_FAIL_KEY, String(set)); return o || set; }
      return Number(localStorage.getItem(RF_FAIL_KEY)) || 0;
    } catch (e) { return 0; }
  }
  /* هل التجديد معطَّل الآن؟ (انتظار أو توقف) */
  function refreshBlocked() { return rfPaused || Date.now() < rfNextAt; }
  /* يتجاهل التوكن الصالح: لا يهم الحجب لو لا حاجة للتجديد */
  function needsRefresh() { return !!sess && !(sess.expires_at - 60 > Date.now() / 1000); }
  function netBanner() {
    if (typeof document === 'undefined' || !document.body || !document.createElement) return;
    let el = document.getElementById && document.getElementById('net-banner');
    if (rfFails < 1) { if (el && el.parentNode) el.parentNode.removeChild(el); return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'net-banner'; el.setAttribute('role', 'status');
      el.innerHTML = '<span></span><button type="button" id="net-banner-retry">إعادة المحاولة</button>';
      document.body.appendChild(el);
      const b = el.querySelector('button'); if (b) b.onclick = function () { resume(true); };
    }
    const t = el.querySelector('span');
    let pend = 0; try { pend = (typeof Sync !== 'undefined' && Sync.pendingCount) ? Sync.pendingCount() : 0; } catch (e) { pend = 0; }
    const pt = pend ? ' معلّق: ' + pend + ' (محفوظ على جهازك).' : '';
    if (t) t.textContent = (rfPaused ? 'الاتصال ضعيف، أوقفنا المحاولة التلقائية مؤقتًا. بياناتك محفوظة وستُرسَل عند رجوع النت.' : 'الاتصال ضعيف، سنعيد المحاولة تلقائيًا عند رجوع النت.') + pt;
  }
  function rfOk() { rfFails = 0; rfNextAt = 0; rfPaused = false; rfFailSince(null); netBanner(); }
  function rfFail() {
    rfFails++;
    rfFailSince(Date.now());
    if (rfFails >= RF_MAX_FAILS) { rfPaused = true; rfNextAt = 0; }
    else rfNextAt = Date.now() + Math.min(RF_BASE_MS * Math.pow(2, rfFails - 1), RF_MAX_MS);
    netBanner();
  }
  /* يستأنف المحاولات (online / عودة للواجهة / يدوي). لا يمسح مدّة «بداية الفشل» حتى ينجح التجديد فعلًا */
  function resume(tryNow) {
    if (!rfFails && !rfPaused && !rfNextAt) return;
    rfFails = 0; rfNextAt = 0; rfPaused = false;
    if (tryNow && sess) { refresh().then(function (r) { if (r && r.ok && on.changed) on.changed(); }); }
  }
  function refresh() {
    if (!sess || !sess.refresh_token) return Promise.resolve({ ok: false, auth: true });
    if (refreshing) return refreshing;
    if (refreshBlocked()) return Promise.resolve({ ok: false, offline: true, cooling: true });
    refreshing = (async function () {
      const r = await Supa.request('POST', '/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: sess.refresh_token } });
      if (r.ok && r.data && r.data.access_token) { setSession(r.data); persist(); rfOk(); return { ok: true }; }
      if (r.config) return { ok: false, offline: true };
      /* رفض صريح من Supabase (التوكن مرفوض/ملغى): خروج مشروع */
      if (!r.offline && r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 408) { rfOk(); return { ok: false, auth: true }; }
      /* غير ذلك (مهلة/شبكة/429/5xx): فشل مؤقت */
      rfFail();
      const since = rfFailSince();
      if (since && Date.now() - since > RF_LOGOUT_MS) { rfOk(); return { ok: false, auth: true, expired: true }; }
      return { ok: false, offline: true };
    })().then(function (x) { refreshing = null; return x; });
    return refreshing;
  }
  /* v3.0.34: فحص يدوي لحالة الجلسة (زر «فحص الاتصال»): يستأنف القاطع ويجرّب التجديد فعليًا لو لزم.
     state: none | valid | renewed | offline | rejected (الرفض الصريح فقط يُخرج المستخدم) */
  async function checkSession() {
    if (!sess) return { ok: false, state: 'none' };
    resume(false);
    if (!needsRefresh()) return { ok: true, state: 'valid' };
    const r = await refresh();
    if (r.ok) return { ok: true, state: 'renewed' };
    if (r.auth) { forceLogout('انتهت الجلسة، برجاء تسجيل الدخول مرة أخرى.'); return { ok: false, state: 'rejected' }; }
    return { ok: false, state: 'offline' };
  }
  async function ensureFresh() {
    if (!sess) return { ok: false, auth: true };
    if (sess.expires_at - 60 > Date.now() / 1000) return { ok: true };
    return refresh();
  }
  function forceLogout(msg) {
    const had = !!sess;
    resetState();
    if (had && on.forced) on.forced(msg);
    return { ok: false, forced: true };
  }
  /* استدعاء بتوكن صالح؛ إن فقدت الجلسة صلاحيتها نخرج المستخدم */
  async function call(fn) {
    const f = await ensureFresh();
    if (!f.ok) {
      if (f.auth) { forceLogout('انتهت الجلسة، برجاء تسجيل الدخول مرة أخرى.'); return { ok: false, authLost: true, status: 401, error: {} }; }
      return { ok: false, offline: true, status: 0, error: {} };
    }
    let r = await fn(sess.access_token);
    if (!r.ok && r.status === 401) {
      const f2 = await refresh();
      if (f2.ok) r = await fn(sess.access_token);
      else if (f2.auth) { forceLogout('انتهت الجلسة، برجاء تسجيل الدخول مرة أخرى.'); return { ok: false, authLost: true, status: 401, error: {} }; }
      else return { ok: false, offline: true, status: 0, error: {} };   // v3.0.34: فشل شبكي في التجديد ليس رفضًا نهائيًا (لا يُسقط عمليات الطابور)
    }
    return r;
  }
  function rpc(name, args) {
    return call(function (t) { return Supa.request('POST', '/rest/v1/rpc/' + name, { token: t, body: args || {} }); });
  }

  /* v3.0.24: استدعاء Edge Function (مهلة اختيارية بالمللي ثانية) */
  function fn(name, body, timeoutMs) {
    return call(function (t) { return Supa.request('POST', '/functions/v1/' + name, { token: t, body: body || {}, timeout: timeoutMs }); });
  }

  /* v3.0.32: نُبلغ السيرفر هل الجهاز فاتح التطبيق مثبّتًا (standalone) أم من المتصفح؛ بلا أي أثر إن لم يُشغَّل SQL 38 */
  function installMode() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return 'standalone';
      if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) return 'standalone';
      if (window.navigator && window.navigator.standalone === true) return 'standalone';
    } catch (e) { /* لا يهم */ }
    return 'browser';
  }
  function reportInstall() {
    if (!me) return;
    try {
      const mode = installMode(), k = 'ds_v2_inst_' + me.id;
      const last = JSON.parse(localStorage.getItem(k) || 'null');
      if (last && last.m === mode && Date.now() - last.t < 6 * 3600 * 1000) return;   // لا نكرر خلال 6 ساعات
      rpc('report_install', { p_mode: mode }).then(function (r) {
        if (r && r.ok) { try { localStorage.setItem(k, JSON.stringify({ m: mode, t: Date.now() })); } catch (e) { /* لا يهم */ } }
      });
    } catch (e) { /* اختياري */ }
  }

  /* v3.0.40: نُبلغ السيرفر بنسخة التطبيق الشغالة على الجهاز (يراها المسؤول/المالك). بلا أثر إن لم يُشغَّل SQL 43.
     لا نكرر خلال 6 ساعات إلا لو تغيّرت النسخة (فيُبلَّغ فورًا بعد كل تحديث). */
  function reportVersion() {
    if (!me) return;
    try {
      const ver = (typeof APP_VERSION === 'string') ? APP_VERSION : '';
      if (!/^v\d{1,3}(\.\d{1,3}){1,3}$/.test(ver)) return;
      const k = 'ds_v2_ver_' + me.id;
      const last = JSON.parse(localStorage.getItem(k) || 'null');
      if (last && last.v === ver && Date.now() - last.t < 6 * 3600 * 1000) return;
      rpc('report_app_version', { p_ver: ver }).then(function (r) {
        if (r && r.ok) { try { localStorage.setItem(k, JSON.stringify({ v: ver, t: Date.now() })); } catch (e) { /* لا يهم */ } }
      });
    } catch (e) { /* اختياري */ }
  }

  /* ---------- الدخول والتسجيل ---------- */
  async function finishSignIn() {
    const tok = sess.access_token;
    const r = await Supa.request('POST', '/rest/v1/rpc/my_profile', { token: tok, body: {} });
    function abort(msg) {
      Supa.request('POST', '/auth/v1/logout?scope=local', { token: tok });
      sess = null; me = null; clearStore();
      return { ok: false, error: msg };
    }
    if (!r.ok) return abort(msgFor(r, 'تعذّر تحميل بيانات الحساب.'));
    const p = mapProfile(r.data);
    if (!p) return abort('لا توجد بيانات لهذا الحساب. تواصل مع المسؤول.');
    if (!p.active) return abort('هذا الحساب معطّل. تواصل مع المسؤول.');
    me = p;
    persist();
    rpc('touch_login', {}).then(function (t) {
      if (t.ok && t.data && t.data.last_login_at && me) { me.lastLogin = t.data.last_login_at; persist(); }
    });
    reportInstall();
    reportVersion();
    lastVerify = Date.now();
    return { ok: true, user: me };
  }
  async function login(email, password, rem) {
    const r = await Supa.request('POST', '/auth/v1/token?grant_type=password', {
      body: { email: String(email || '').trim().toLowerCase(), password: String(password || '') }
    });
    if (!r.ok || !r.data || !r.data.access_token) {
      /* v3.0.22: badCred = رفض بيانات الدخول فقط (لا يُحسب انقطاع الشبكة ولا 429) */
      const ec = String((r.error && r.error.code) || '').toLowerCase();
      const em = String((r.error && r.error.message) || '').toLowerCase();
      const badCred = !r.offline && !r.config && r.status !== 429 && (ec === 'invalid_credentials' || em.indexOf('invalid login') !== -1);
      return { ok: false, error: msgFor(r, 'تعذّر تسجيل الدخول.'), badCred: badCred };
    }
    remember = !!rem;
    setSession(r.data);
    return finishSignIn();
  }
  async function signup(f) {
    /* v3.0.29: فحص مسبق لتكرار رقم التليفون (إن لم تُشغَّل SQL 37 بعد يُتجاهل الفحص ويكمل التسجيل) */
    const pa = await Supa.request('POST', '/rest/v1/rpc/phone_available', { body: { p_phone: String(f.phone || '') } });
    if (pa.ok && pa.data === false) return { ok: false, error: msgFor({ error: { message: 'duplicate_phone' } }) };
    const r = await Supa.request('POST', '/auth/v1/signup', {
      body: {
        email: String(f.email || '').trim().toLowerCase(),
        password: String(f.password || ''),
        data: { full_name: String(f.name || '').trim(), phone: f.phone, stage: f.stage }
      }
    });
    if (!r.ok) return { ok: false, error: msgFor(r, 'تعذّر إنشاء الحساب.') };
    if (!r.data || !r.data.access_token) {
      return { ok: false, error: 'تم تسجيل الحساب لكن الخادم طلب تأكيد البريد. تواصل مع المسؤول لإيقاف «تأكيد البريد».' };
    }
    remember = true;
    setSession(r.data);
    return finishSignIn();
  }
  function logout() {
    const tok = sess && sess.access_token;
    resetState();
    if (tok) Supa.request('POST', '/auth/v1/logout?scope=local', { token: tok });
  }

  /* ---------- استعادة الجلسة والتحقق ---------- */
  function restore() {
    purgeLegacy();
    const s = readStore();
    const d = s && s.data;
    if (!d || !d.sess || !d.sess.refresh_token || !d.user || !d.user.id || !d.user.active) {
      if (s) clearStore();
      return null;
    }
    sess = d.sess; me = d.user; remember = s.remember;
    return me;
  }
  /* يتحقق من حالة الحساب في السيرفر. المعطّل أو المحذوف يُخرَج فورًا */
  async function verify(force) {
    if (!sess || !me) return { ok: false };
    if (!force && Date.now() - lastVerify < 45000) return { ok: true, skipped: true };
    lastVerify = Date.now();
    const r = await rpc('my_profile', {});
    if (!r.ok) return { ok: false, offline: !!r.offline };
    const p = mapProfile(r.data);
    if (!p) return forceLogout('هذا الحساب لم يعد موجودًا.');
    if (!p.active) return forceLogout('تم تعطيل هذا الحساب. تواصل مع المسؤول.');
    const changed = me.role !== p.role || me.name !== p.name || me.stageCode !== p.stageCode;
    me = p; persist();
    reportInstall();
    reportVersion();
    if (changed && on.changed) on.changed();
    return { ok: true, changed: changed };
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && sess) { resume(false); verify(false); }
  });
  window.addEventListener('online', function () { if (sess) { resume(false); verify(true); } });

  /* ---------- الحسابات والإجراءات ---------- */
  async function loadAccounts() {
    if (!me || (me.role !== 'admin' && me.role !== 'owner')) { accounts = []; return { ok: true }; }
    const r = await call(function (t) {
      return Supa.request('GET',
        '/rest/v1/profiles?select=*&order=created_at.desc',
        { token: t });
    });
    if (!r.ok) return { ok: false, error: msgFor(r, 'تعذّر تحديث قائمة الحسابات.') };
    accounts = (Array.isArray(r.data) ? r.data : []).map(mapProfile).filter(Boolean);
    return { ok: true };
  }
  async function action(name, args) {
    const r = await rpc(name, args);
    return r.ok ? { ok: true } : { ok: false, error: msgFor(r, 'تعذّر تنفيذ الإجراء.') };
  }
  const setStatus = function (id, status) { return action('admin_set_status', { p_uid: id, p_status: status }); };
  const deleteAccount = function (id) { return action('admin_delete_account', { p_uid: id }); };
  const setRole = function (id, role) { return action('owner_set_role', { p_uid: id, p_role: role }); };
  async function updateName(name) {
    const r = await action('update_my_name', { p_name: name });
    if (r.ok && me) { me.name = String(name).trim(); persist(); }
    return r;
  }
  /* v1.5: تعديل بيانات حساب (الاسم، التليفون، المرحلة) — مسؤول/مالك. لو الحساب هو حسابي نحدّث النسخة المحلية */
  async function updateProfile(id, name, phone, stage) {
    const r = await action('admin_update_profile', { p_uid: id, p_name: name, p_phone: phone, p_stage: stage });
    if (r.ok && me && me.id === id) {
      me.name = String(name).trim(); me.phone = String(phone).trim();
      me.stageCode = stage; me.stage = stageLabel(stage); persist();
    }
    return r;
  }
  /* v2.0.6: بعد نجاح التغيير نخبر السيرفر (يرفع الإجبار ويسجّل الحركة). marked=false لو تعذّر ذلك (لا يُفشل التغيير نفسه) */
  async function changePassword(pw) {
    const r = await call(function (t) { return Supa.request('PUT', '/auth/v1/user', { token: t, body: { password: pw } }); });
    if (!r.ok) return { ok: false, error: msgFor(r, 'تعذّر تغيير كلمة المرور.') };
    const m = await markPasswordChanged();
    return { ok: true, marked: m.ok };
  }
  async function markPasswordChanged() {
    const m = await rpc('my_password_changed', {});
    if (m.ok && me) { me.mustChange = false; persist(); }
    return m.ok ? { ok: true } : { ok: false, error: msgFor(m, 'تعذّر إنهاء تغيير كلمة المرور.') };
  }
  /* v2.0.6: المسؤول/المالك يعيّن كلمة مرور مؤقتة لحساب (تُولَّد في الواجهة وتُرسل مرة واحدة ولا تُحفظ) */
  const setTempPassword = function (id, pw) { return action('admin_set_temp_password', { p_uid: id, p_password: pw }); };
  /* v2.0.6: سجل الحركات (مسؤول/مالك). args = معاملات staff_activity_list */
  async function activity(args) {
    const r = await rpc('staff_activity_list', args || {});
    if (r.ok) return { ok: true, data: r.data || { items: [], has_more: false, actors: [] } };
    if (r.status === 404) return { ok: false, error: 'لم يتم تشغيل ملف SQL رقم 23 على الخادم بعد.' };
    return { ok: false, error: msgFor(r, 'تعذّر تحميل السجل.') };
  }

  return {
    STAGE_OPTIONS: STAGE_OPTIONS,
    configured: Supa.configured,
    on: on,
    normalizePhone: normalizePhone,
    restore: restore,
    login: login,
    signup: signup,
    logout: logout,
    verify: verify,
    resume: resume,
    checkSession: checkSession,
    refreshBlocked: function () { return refreshBlocked() && needsRefresh(); },
    getUser: function () { return me; },
    getAccounts: function () { return accounts; },
    loadAccounts: loadAccounts,
    setStatus: setStatus,
    deleteAccount: deleteAccount,
    setRole: setRole,
    updateName: updateName,
    updateProfile: updateProfile,
    changePassword: changePassword,
    setTempPassword: setTempPassword,
    markPasswordChanged: markPasswordChanged,
    activity: activity,
    /* v1.2: للمزامنة (js/sync.js) — استدعاء بتوكن صالح مع تجديد/خروج إجباري عند فقد الجلسة */
    rpc: rpc,
    fn: fn,
    get: function (path) { return call(function (t) { return Supa.request('GET', path, { token: t }); }); },
    errText: msgFor
  };
})();
