'use strict';
/* الخدمة اليومية v1.5 — تسجيل الـService Worker وتحديث تلقائي آمن.
   السلوك:
   - الـSW الجديد يُحمَّل في الخلفية وينتظر (لا skipWaiting من الـSW نفسه).
   - يُفعَّل تلقائيًّا (ثم تُعاد الصفحة مرة واحدة) فقط عندما يكون «آمنًا» و«هادئًا»:
       آمن  = لا مسابقة قيد الحل، لا بيانات في الطابور لم تُرفع، لا نص قيد الكتابة (مشاركة/نموذج إدارة).
       هادئ = لا لمس للشاشة منذ ٦٠ ثانية، أو التطبيق في الخلفية، أو التطبيق فُتح للتو ولم يلمسه المستخدم بعد.
   - v3.0.35: لو لم يتحدّث التطبيق تلقائيًّا خلال دقيقتين من اكتشاف نسخة أحدث (سواء الـSW الجديد جاهز وينتظر، أو لم يلتقطه المتصفح أصلًا
     والسيرفر يحمل رقمًا أحدث في sw.js) تظهر لافتة «حدّث الآن» لأي مستخدم (خادم/مسؤول/مالك). الزر يحترم نفس حمايات المسابقة والطابور والكتابة،
     وإن لم يلتقط المتصفح النسخة الجديدة يمسح كاش الصدفة فقط (ds-*) ويلغي تسجيل الـSW ويعيد التحميل — بيانات المستخدم والطابور وكاش الأسفار لا تُمسّ.
     لا يعمل الإجراء الجذري أوفلاين أبدًا (حتى لا يُكسر التطبيق بلا شبكة).
   - v3.0.40: (أ) تحديث تلقائي كامل: لو السيرفر يحمل نسخة أحدث ولم يلتقطها المتصفح، ينفّذ الجهاز الإجراء الجذري تلقائيًّا
     (بلا لافتة وبلا انتظار) متى كان «آمنًا» و«هادئًا» ومتصلًا — بحدّ محاولة واحدة لكل نسخة في الساعة (يمنع حلقة إعادة التحميل).
     (ب) زر «فرض التحديث» اليدوي في «حسابي» (DSUpdate.manualForce) بنفس الحمايات + تأكيد.
     (ج) إعادة التحميل برابط فيه _fu=<وقت> لكسر كاش HTTP للصفحة، ويُنظَّف الرابط فور التحميل.
   - المسودة: كتابة المشاركة تُحفظ تلقائيًّا في app.js، فلا تضيع حتى لو أُعيد تحميل الصفحة. */
(function () {
  if (!('serviceWorker' in navigator)) return;
  var IDLE_MS = 60 * 1000, BANNER_AFTER_MS = 2 * 60 * 1000, CHECK_EVERY = 10 * 60 * 1000, TICK = 10 * 1000;
  var reg = null, waiting = null, asked = false, reloading = false, waitingSince = 0;
  var hadController = !!navigator.serviceWorker.controller;
  var lastTouch = Date.now(), interacted = false;
  var remoteVer = null, remoteSince = 0, busy = false;
  var AUTO_KEY = 'ds_v3_autoforce', AUTO_GAP_MS = 60 * 60 * 1000;

  /* v3.0.40: ننظّف معامل كسر الكاش (_fu) من الرابط بعد إعادة التحميل */
  try {
    var _u = new URL(window.location.href);
    if (_u.searchParams.has('_fu')) { _u.searchParams.delete('_fu'); window.history.replaceState(null, '', _u.pathname + _u.search + _u.hash); }
  } catch (e) {}

  function vparts(v) { var m = /^v(\d+(?:\.\d+)*)$/.exec(String(v || '')); return m ? m[1].split('.').map(Number) : null; }
  function remoteNewer() {
    var a = vparts(remoteVer), b = vparts(typeof APP_VERSION === 'string' ? APP_VERSION : '');
    if (!a || !b) return false;
    for (var i = 0; i < Math.max(a.length, b.length); i++) { var d = (a[i] || 0) - (b[i] || 0); if (d) return d > 0; }
    return false;
  }
  function autoTried() {
    try { var o = JSON.parse(localStorage.getItem(AUTO_KEY) || 'null'); return !!(o && o.v === remoteVer && Date.now() - o.t < AUTO_GAP_MS); } catch (e) { return false; }
  }
  function markAuto() { try { localStorage.setItem(AUTO_KEY, JSON.stringify({ v: remoteVer, t: Date.now() })); } catch (e) {} }

  function quizBusy() { try { return typeof window.isQuizInProgress === 'function' && window.isQuizInProgress(); } catch (e) { return false; } }
  function unsynced() { try { return typeof Sync !== 'undefined' && Sync.pendingCount() > 0; } catch (e) { return false; } }
  function typing() { try { return typeof window.hasUnsavedInput === 'function' && window.hasUnsavedInput(); } catch (e) { return false; } }
  function safeNow() { return !quizBusy() && !unsynced() && !typing(); }
  function idleNow() {
    return document.hidden || !interacted || (Date.now() - lastTouch >= IDLE_MS);
  }

  ['pointerdown', 'touchstart', 'keydown', 'scroll', 'input', 'wheel'].forEach(function (ev) {
    window.addEventListener(ev, function () { interacted = true; lastTouch = Date.now(); }, { passive: true, capture: true });
  });

  function bar() {
    var el = document.getElementById('update-bar');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'update-bar';
    el.className = 'update-bar';
    el.setAttribute('role', 'status');
    el.innerHTML = '<span id="update-bar-msg">يتوفر تحديث جديد للتطبيق</span><button type="button" class="btn btn-gold btn-sm" id="update-now">🔄 حدّث الآن</button>';
    document.body.appendChild(el);
    document.getElementById('update-now').addEventListener('click', applyNow);
    return el;
  }
  function showBar() {
    try {
      var b = bar(), m = document.getElementById('update-bar-msg');
      if (m) m.textContent = 'يتوفر تحديث جديد للتطبيق' + (remoteVer ? ' (' + remoteVer + ')' : '');
      b.classList.add('show');
    } catch (e) {}
  }
  function hideBar() { try { var el = document.getElementById('update-bar'); if (el) el.classList.remove('show'); } catch (e) {} }
  function toast(msg, kind) { if (typeof showToast === 'function') showToast(msg, kind || 'warning'); }
  function offline() { return navigator.onLine === false; }

  /* رقم النسخة المنشورة على السيرفر: نقرأ sw.js نفسه (الـSW لا يعترضه) بلا كاش.
     يكشف حالة «المتصفح لم يلتقط الـSW الجديد» التي لا يراها حدث waiting. */
  function checkRemote() {
    if (offline() || typeof fetch !== 'function') return;
    fetch('sw.js?_=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : null; }).then(function (t) {
      var m = t && t.match(/const VERSION = '(v[\d.]+)'/);
      if (!m) return;
      remoteVer = m[1];
      if (typeof APP_VERSION === 'string' && remoteVer !== APP_VERSION) { if (!remoteSince) remoteSince = Date.now(); }
      else { remoteSince = 0; if (!waiting) hideBar(); }
    }).catch(function () {});
  }

  /* الإجراء الجذري: مسح كاش الصدفة (ds-<version>) فقط وإلغاء تسجيل الـSW ثم إعادة التحميل من الشبكة.
     لا يمس localStorage (الطابور/الحساب) ولا ds-books-* ولا ds-fonts-*. */
  async function forceRefresh() {
    if (offline()) { toast('لا يوجد اتصال بالإنترنت. اتصل ثم اضغط «حدّث الآن».'); return; }
    reloading = true;
    try {
      var keys = await caches.keys();
      await Promise.all(keys.filter(function (k) { return /^ds-/.test(k) && !/^ds-books-/.test(k) && !/^ds-fonts-/.test(k); }).map(function (k) { return caches.delete(k); }));
    } catch (e) {}
    try {
      var regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(function (r) { return r.unregister(); }));
    } catch (e) {}
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('_fu', String(Date.now()));
      window.location.replace(u.href);
    } catch (e) { window.location.reload(); }
  }

  /* v3.0.40: زر «فرض التحديث» اليدوي (حسابي): نفس حمايات «حدّث الآن» + تأكيد، ثم الإجراء الجذري دائمًا */
  async function manualForce() {
    if (busy) return;
    if (offline()) { toast('لا يوجد اتصال بالإنترنت. اتصل ثم أعد المحاولة.'); return; }
    if (quizBusy()) { toast('أنهِ المسابقة الحالية أولًا ثم حدّث.'); return; }
    if (typing()) { toast('أرسل ما تكتبه أو امسحه أولًا ثم حدّث.'); return; }
    var ok = true;
    try { ok = window.confirm('سيُعاد تحميل التطبيق بأحدث نسخة. بياناتك وتقدّمك لا تتأثر. متابعة؟'); } catch (e) {}
    if (!ok) return;
    busy = true;
    var btn = document.getElementById('force-update-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التحديث…'; }
    try {
      if (unsynced()) { try { await Sync.flush(); } catch (e) {} }
      if (unsynced()) { toast('بعض بياناتك لم تُرفع بعد. اتصل بالإنترنت ثم أعد المحاولة.'); return; }
      await forceRefresh();
    } finally {
      busy = false;
      if (btn && !reloading) { btn.disabled = false; btn.textContent = '🔄 فرض التحديث'; }
    }
  }

  function activate() {
    if (!waiting || asked) return;
    asked = true;
    try { waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
  }
  /* زر «حدّث الآن» اليدوي: لا يتجاوز حماية المسابقة، ويحاول رفع الطابور أولًا */
  async function applyNow() {
    if (quizBusy()) { if (typeof showToast === 'function') showToast('أنهِ المسابقة الحالية أولًا ثم حدّث.', 'warning'); return; }
    if (unsynced()) { try { await Sync.flush(); } catch (e) {} }
    if (unsynced()) { if (typeof showToast === 'function') showToast('بعض بياناتك لم تُرفع بعد. اتصل بالإنترنت ثم حدّث.', 'warning'); return; }
    if (typing()) { if (typeof showToast === 'function') showToast('أرسل ما تكتبه أو امسحه أولًا ثم حدّث.', 'warning'); return; }
    if (busy) return;
    busy = true;
    var btn = document.getElementById('update-now');
    if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التحديث…'; }
    try {
      if (!waiting && reg && !offline()) {
        /* لا SW منتظر: نطلب من المتصفح فحصًا فوريًّا وننتظر ظهوره قليلًا */
        try { await reg.update(); } catch (e) {}
        for (var i = 0; i < 12 && !waiting; i++) await new Promise(function (r) { setTimeout(r, 500); });
      }
      if (waiting) {
        activate();
        /* لو لم يحدث controllerchange خلال ٦ ثوانٍ نلجأ للإجراء الجذري */
        setTimeout(function () { if (!reloading) forceRefresh(); }, 6000);
      } else {
        await forceRefresh();
      }
    } finally {
      busy = false;
      if (btn && !reloading) { btn.disabled = false; btn.textContent = '🔄 حدّث الآن'; }
    }
  }

  /* قرار التفعيل التلقائي: يُستدعى دوريًّا وعند كل حدث مناسب */
  function tick() {
    if (asked) return;
    if (waiting && safeNow() && idleNow()) { activate(); return; }
    /* v3.0.40: السيرفر أحدث والمتصفح لم يلتقط الـSW الجديد: تحديث تلقائي جذري عند الأمان والهدوء (محاولة واحدة/نسخة/ساعة) */
    if (!waiting && !reloading && !busy && remoteSince && remoteNewer() && !offline() && !autoTried() && safeNow() && idleNow()) {
      markAuto(); forceRefresh(); return;
    }
    var since = waitingSince || remoteSince;
    if (since && Date.now() - since >= BANNER_AFTER_MS) showBar();
  }

  function onWaiting(w) { waiting = w; if (!waitingSince) waitingSince = Date.now(); tick(); }

  function track(r) {
    if (r.waiting && navigator.serviceWorker.controller) onWaiting(r.waiting);
    r.addEventListener('updatefound', function () {
      var nw = r.installing;
      if (!nw) return;
      nw.addEventListener('statechange', function () {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) onWaiting(nw);
      });
    });
  }
  function check() { try { if (reg && navigator.onLine !== false) reg.update().catch(function () {}); } catch (e) {} checkRemote(); }

  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (reloading || !asked || !hadController) return;   // أول تثبيت (clients.claim) لا يعيد التحميل
    reloading = true;
    window.location.reload();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) tick(); else check();
  });
  window.addEventListener('online', check);
  setInterval(check, CHECK_EVERY);
  setInterval(tick, TICK);

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (r) {
      reg = r; track(r); check();
    }).catch(function (err) { console.warn('تعذّر تسجيل الـService Worker:', err); });
  });

  /* للاختبار والتشخيص فقط */
  window.DSUpdate = { tick: tick, applyNow: applyNow, forceRefresh: forceRefresh, manualForce: manualForce, state: function () { return { waiting: !!waiting, asked: asked, safe: safeNow(), idle: idleNow(), interacted: interacted, remoteVer: remoteVer, remoteSince: remoteSince }; } };
})();
