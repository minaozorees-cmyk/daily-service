'use strict';
/* الخدمة اليومية — الجولة التعريفية (خادم / مسؤول / مالك).
   - تظهر مرة واحدة على الأقل لكل خادم (قديم أو جديد) ولكل «طبقة دور» على هذا الجهاز، وتُعاد من «حسابي».
   - المسؤول الجديد يرى طبقتي الخادم والمسؤول، والمالك الجديد الطبقات الثلاث.
     وترقية خادم إلى مسؤول لاحقًا تُظهر طبقة المسؤول فقط.
   - لا تبدأ أثناء مسابقة أو كتابة أو رفع معلّق أو نافذة مفتوحة؛ تنتظر حتى تهدأ الشاشة (حتى ~30 دقيقة في الجلسة).
   - لا تغيّر أي بيانات ولا تكتب في السيرفر. الحفظ في localStorage فقط. */
(function () {
  var TOUR_V = 1;                 // ارفعه لإعادة إظهار الجولة للجميع بعد تغيير جوهري في خطواتها
  var KEY = 'ds_v2_tour_';        // + معرّف المستخدم
  var LAYERS = ['servant', 'admin', 'owner'];
  var POLL_MS = 3000, POLL_MAX = 600;   // 600 محاولة × 3 ثوانٍ ≈ 30 دقيقة من الانتظار الهادئ في الجلسة الواحدة
  var QUIET_MS = 1500;                  // لا نبدأ إن لمس المستخدم الشاشة خلال هذه المدة
  var seenInPage = {};
  var timer = null, st = null, ui = null, raf = 0, lastTouch = 0;

  function byId(id) { return document.getElementById(id); }
  function ar(n) { return String(n); }   // v3.0.8: أرقام 0-9 في كل الواجهة
  function me() { try { return typeof getCurrentUser === 'function' ? getCurrentUser() : null; } catch (e) { return null; } }
  function pb(p) { return '#admin-sub-nav .sub-btn[data-panel="' + p + '"]'; }
  function layersFor(role) { return role === 'owner' ? LAYERS.slice() : role === 'admin' ? ['servant', 'admin'] : ['servant']; }
  function activeTab() { var n = document.querySelector('.nav-item.active'); return n ? n.getAttribute('data-tab') || '' : ''; }
  function activeSub() { var b = document.querySelector('.today-sub-btn.active'); return b ? b.getAttribute('data-sub') || '' : ''; }
  function activePanel() { var b = document.querySelector('#admin-sub-nav .sub-btn.active'); return b ? b.getAttribute('data-panel') || '' : ''; }

  ['pointerdown', 'touchstart', 'keydown', 'scroll', 'input'].forEach(function (ev) {
    window.addEventListener(ev, function () { lastTouch = Date.now(); }, { passive: true, capture: true });
  });

  /* l = الطبقة، t = العنوان، b = النص، tab/sub/panel = أين ننتقل، open = فتح الإعدادات، g = قائمة محدِّدات الهدف (أول ظاهر يُظلَّل) */
  var STEPS = [
    /* ---------- الخادم (8) ---------- */
    { l: 'servant', t: 'أهلًا بك في الخدمة اليومية', b: 'جولة سريعة تعرّفك على التطبيق. يمكنك تخطيها الآن وإعادتها في أي وقت من «حسابي».', tab: 'today', sub: 'plan', g: [] },
    { l: 'servant', t: 'شعار اليوم', b: 'في أعلى «اليوم» شاهد روحي يتغيّر كل يوم.', tab: 'today', sub: 'plan', g: ['#hero-slogan-text'] },
    { l: 'servant', t: 'الخطة اليومية', b: 'هنا خطة يومك: القراءة والتأمل والصلاة والخدمة.', tab: 'today', sub: 'plan', g: ['.today-sub-btn[data-sub="plan"]'] },
    { l: 'servant', t: 'القراءة والأجبية', b: 'من «قراءة» تفتح أي سفر وأصحاح. وفي الأجبية اختر «الصلاة كلها» أو قسمًا واحدًا وتنقّل بزرّي السابق والتالي. الأصحاح الذي لم يحن موعده أو أُغلق يظهر 🔒.', tab: 'today', sub: 'reading', g: ['#reading-selectors', '.today-sub-btn[data-sub="reading"]'] },
    { l: 'servant', t: 'المسابقة', b: 'تحلّ الأصحاح المفتوح وتُحفظ أفضل درجة لك. إن انتهى الوقت أو احتجت محاولة إضافية فاطلب من المسؤول كود فتح. لا تغادر الشاشة أثناء الحل.', tab: 'contest', g: ['#contest-book-badge', '#tab-contest .card'] },
    { l: 'servant', t: 'المشاركات', b: 'اكتب تأملك أو آية لمست قلبك. المشاركة العامة يراها الخدام، والخاصة لا يراها غيرك.', tab: 'posts', g: ['#new-post-text'] },
    { l: 'servant', t: 'حسابي', b: 'هنا أفضل نتيجة لك ومحاولاتك واستمراريتك وأوسمتك.', tab: 'profile', g: ['#honor-ring'] },
    { l: 'servant', t: 'الإعدادات', b: 'غيّر اسمك وكلمة المرور وحجم الخط، وأبلغ عن أي مشكلة، وأعد هذه الجولة من هنا. وما تكتبه يُحفظ ويُرفع تلقائيًا عند عودة الإنترنت.', tab: 'profile', open: 'settings', g: ['#ob-replay-btn', '#settings-card'] },

    /* ---------- المسؤول (12) ---------- */
    { l: 'admin', t: 'أدوات المسؤول', b: 'ظهر لك تبويب «الإدارة». الخطوات التالية تشرح أهم لوحاته.', tab: 'admin', g: ['#nav-admin'] },
    { l: 'admin', t: 'قائمة الإدارة', b: 'اللوحات في شريط أفقي، وزر ☰ يفتح قائمة مرتبة: المحتوى، المسابقات، الخدام.', tab: 'admin', g: ['#admin-menu-btn'] },
    { l: 'admin', t: 'الخطة اليومية', b: 'اختر التاريخ واكتب خطة اليوم. إن لم تكن هناك خطة لليوم يرى الخادم رسالة بأقرب يوم قادم.', panel: 'plan', g: [pb('plan')] },
    { l: 'admin', t: 'شعار اليوم', b: 'ارفع ملف الشواهد، راجع المعاينة ثم احفظ. الحفظ يستبدل القائمة كلها، وتغيير حجم القائمة أو ترتيبها يغيّر شاهد اليوم.', panel: 'plan', g: ['#admin-slogans-box'] },
    { l: 'admin', t: 'توزيع الخطة', b: 'وزّع أصحاحات سفر على أيام الخطة: معاينة أولًا ثم تنفيذ بعد تأكيدك. الأيام التي فيها قراءة محفوظة تُتخطّى.', panel: 'bulk', g: [pb('bulk')] },
    { l: 'admin', t: 'مواعيد المسابقة', b: 'لكل أصحاح موعد فتح وإغلاق اختياري بتوقيت القاهرة. عدّل ما تريد ثم احفظ الكل مرة واحدة.', panel: 'schedule', g: [pb('schedule')] },
    { l: 'admin', t: 'أكواد الفتح', b: 'أعطِ خادمًا كودًا لمحاولة إضافية أو لحل مسابقة بعد انتهاء وقتها. مدة الكود من 5 دقائق إلى 7 أيام.', panel: 'unlock', g: [pb('unlock')] },
    { l: 'admin', t: 'متابعة الخدام', b: 'تراقب هنا تقدّم كل خادم في القراءة والمسابقة.', panel: 'tracking', g: [pb('tracking')] },
    { l: 'admin', t: 'النتائج المباشرة', b: 'ترى ترتيب المسابقة لحظة بلحظة. بعد انتهاء وقتها يظهر زر «النتيجة النهائية»، وبجوار نتيجة كل مشارك زر واتساب لإرسالها له.', panel: 'live', g: [pb('live')] },
    { l: 'admin', t: 'الحسابات', b: 'ابحث بالاسم وعدّل الاسم والتليفون والمرحلة، أو عطّل الحساب. لا يمكنك تعديل حساب المالك ولا حسابك.', panel: 'accounts', g: [pb('accounts')] },
    { l: 'admin', t: 'الإشراف', b: 'يمكنك إخفاء المشاركات العامة أو حذفها. المشاركات الخاصة معزولة ولا تظهر لك.', panel: 'moderation', g: [pb('moderation')] },
    { l: 'admin', t: 'سجل الحركات', b: 'سجل للقراءة فقط بما جرى في التطبيق: الدخول وكلمات المرور والخطة والحسابات. صفّه بالنوع أو المستخدم أو التاريخ.', panel: 'activity', g: [pb('activity')] },

    /* ---------- المالك (7) ---------- */
    { l: 'owner', t: 'صلاحيات المالك', b: 'لك لوحات إضافية لا يراها المسؤول. الخطوات التالية تشرحها.', tab: 'admin', g: [] },
    { l: 'owner', t: 'تغيير الأدوار', b: 'من «الحسابات» غيّر دور أي حساب بين خادم ومسؤول ومالك، ما عدا حسابك.', panel: 'accounts', g: [pb('accounts')] },
    { l: 'owner', t: 'الأسفار', b: 'زر تسجيل الأسفار يفحص كل ملفات الأسفار ثم يعرض معاينة، وبعد تأكيدك ينفّذ. لا يحذف أي سفر.', panel: 'books', g: ['#admin-bulkbooks-box', pb('books')] },
    { l: 'owner', t: 'أسئلة المسابقة', b: 'تعدّل أسئلة المسابقة كملف نصي بصيغة محددة ثم تضغط زر التحديث. خذ نسخة احتياطية قبل التعديل.', panel: 'json', g: [pb('json')] },
    { l: 'owner', t: 'الدعم', b: 'تظهر هنا الأخطاء التي رفعتها أجهزة الخدام وتقاريرهم اليدوية، بلا كلمات مرور ولا إجابات ولا مشاركات. يُمسح الأقدم من 14 يومًا تلقائيًا.', panel: 'support', g: [pb('support')] },
    { l: 'owner', t: 'النسخة الاحتياطية', b: 'احفظ نسخة قبل أي تغيير كبير، وتشمل الأسفار والخطة والمسابقات. ومنها تستعيد عند الحاجة.', panel: 'backup', g: [pb('backup')] },
    { l: 'owner', t: 'منطقة الخطر', b: 'مسح بيانات الخدام أو المسابقات أو الخطة لا رجوع عنه إلا بنسخة احتياطية. تُحفظ نسخة تلقائيًا قبل المسح، ويلزم كتابة DELETE للتأكيد.', panel: 'backup', g: ['#danger-zone'] }
  ];

  /* ---------- الحفظ (على الجهاز) ---------- */
  function load(u) {
    try {
      var o = JSON.parse(localStorage.getItem(KEY + u.id) || 'null');
      return o && typeof o === 'object' && o.v === TOUR_V ? o : { v: TOUR_V };
    } catch (e) { return { v: TOUR_V }; }
  }
  function save(u, o) { try { localStorage.setItem(KEY + u.id, JSON.stringify(o)); } catch (e) { /* لا يهم */ } }
  function pending(u) {
    var o = load(u);
    return layersFor(u.role).filter(function (l) { return !o[l]; });
  }

  /* ---------- هل الشاشة هادئة؟ ---------- */
  function visible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function ready() {
    try {
      if (document.hidden) return false;
      if (Date.now() - lastTouch < QUIET_MS) return false;
      if (!visible(document.querySelector('.bottom-nav'))) return false;
      if (activeTab() === 'contest') return false;
      if (typeof isQuizInProgress === 'function' && isQuizInProgress()) return false;
      if (typeof hasUnsavedInput === 'function' && hasUnsavedInput()) return false;
      if (typeof Sync !== 'undefined' && Sync.pendingCount && Sync.pendingCount() > 0) return false;
      if (document.querySelector('.modal-overlay.open, #admin-drawer.open, #update-bar.show, #forceChangeOverlay.on')) return false;
    } catch (e) { return false; }
    return true;
  }
  function schedule(n) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      var u = me();
      if (!u || st || seenInPage[u.id] || !pending(u).length) return;
      if (ready()) { begin(u, pending(u), false); return; }
      if (n < POLL_MAX) schedule(n + 1);          // نحو 30 دقيقة ثم نتوقف حتى الدخول التالي أو العودة من الخلفية
    }, n === 0 ? 1500 : POLL_MS);
  }
  function maybeStart() {
    var u = me();
    if (!u || st || seenInPage[u.id] || !pending(u).length) return;
    schedule(0);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) maybeStart(); });

  /* ---------- الواجهة ---------- */
  function buildUi() {
    var root = document.createElement('div');
    root.className = 'ob-root ob-nospot';
    root.id = 'ob-root';
    root.innerHTML =
      '<div class="ob-shield"></div><div class="ob-spot"></div>' +
      '<div class="ob-card ob-bottom" role="dialog" aria-modal="true" aria-label="جولة تعريفية">' +
      '<div class="ob-count"></div><div class="ob-title"></div><div class="ob-body" aria-live="polite"></div>' +
      '<div class="ob-actions">' +
      '<button type="button" class="btn btn-outline btn-sm ob-prev">› السابق</button>' +
      '<button type="button" class="btn btn-primary btn-sm ob-next">التالي ‹</button>' +
      '</div>' +
      '<button type="button" class="ob-skip">تخطي الجولة</button>' +
      '</div>';
    ui = {
      root: root,
      spot: root.querySelector('.ob-spot'),
      card: root.querySelector('.ob-card'),
      count: root.querySelector('.ob-count'),
      title: root.querySelector('.ob-title'),
      body: root.querySelector('.ob-body'),
      prev: root.querySelector('.ob-prev'),
      next: root.querySelector('.ob-next'),
      skip: root.querySelector('.ob-skip')
    };
    ui.prev.onclick = function () { if (st && st.i > 0) show(st.i - 1); };
    ui.next.onclick = function () {
      if (!st) return;
      if (st.i >= st.steps.length - 1) end(); else show(st.i + 1);
    };
    ui.skip.onclick = function () { end(); };
  }

  function go(s) {
    try {
      var tab = s.tab || (s.panel ? 'admin' : '');
      if (tab && typeof switchTab === 'function') switchTab(tab);
      if (s.sub && typeof switchTodaySub === 'function') switchTodaySub(s.sub);
      if (s.panel && typeof switchAdminSub === 'function') {
        var b = document.querySelector(pb(s.panel));
        if (b) switchAdminSub(s.panel, b);
      }
      if (s.open === 'settings') {                 // نفتح بطاقة الإعدادات (المطويّة) ليظهر زر إعادة الجولة، ونطويها عند الانتهاء
        var sc = byId('settings-card');
        if (sc && !sc.classList.contains('open') && typeof toggleSettings === 'function') {
          toggleSettings();
          if (st) st.openedSettings = true;
        }
      }
    } catch (e) { /* لا نوقف الجولة */ }
  }

  function findTarget(s) {
    var g = s.g || [];
    for (var k = 0; k < g.length; k++) {
      var el = document.querySelector(g[k]);
      if (visible(el)) return el;
    }
    return null;
  }

  function place(doScroll) {
    if (!st || !ui) return;
    var s = st.steps[st.i], el = findTarget(s), vh = window.innerHeight || 640;
    if (el && doScroll) { try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' }); } catch (e) { /* لا يهم */ } }
    var r = el ? el.getBoundingClientRect() : null;
    var small = !!r && r.height <= vh * 0.5 && r.width > 0;
    ui.root.classList.toggle('ob-nospot', !small);
    ui.card.className = 'ob-card ' + (!r ? 'ob-center' : (small && r.top + r.height / 2 > vh * 0.5 ? 'ob-top' : 'ob-bottom'));
    if (!small) { ui.spot.style.display = 'none'; return; }
    var pad = 6;
    ui.spot.style.display = 'block';
    ui.spot.style.top = (r.top - pad) + 'px';
    ui.spot.style.left = (r.left - pad) + 'px';
    ui.spot.style.width = (r.width + pad * 2) + 'px';
    ui.spot.style.height = (r.height + pad * 2) + 'px';
  }
  function onMove() {
    if (raf) return;
    raf = requestAnimationFrame(function () { raf = 0; place(false); });
  }

  function show(i) {
    if (!st || !ui) return;
    var s = st.steps[i], last = i === st.steps.length - 1;
    st.i = i;
    go(s);
    ui.count.textContent = 'الخطوة ' + ar(i + 1) + ' من ' + ar(st.steps.length);
    ui.title.textContent = s.t;
    ui.body.textContent = s.b;
    ui.prev.disabled = i === 0;
    ui.next.textContent = last ? 'تم ✓' : 'التالي ‹';
    ui.skip.style.display = last ? 'none' : '';
    ui.spot.style.display = 'none';
    ui.root.classList.add('ob-nospot');           // خلفية معتمة حتى يتحدد الهدف
    ui.card.className = 'ob-card ob-center';
    clearTimeout(st.tm); clearTimeout(st.tm2);
    st.tm = setTimeout(function () { place(true); }, 450);    // بعد انتهاء تمرير switchTab الناعم
    st.tm2 = setTimeout(function () { place(false); }, 1000); // وبعد انتهاء حركة فتح الإعدادات
    try { ui.next.focus({ preventScroll: true }); } catch (e) { /* لا يهم */ }
  }

  function onKey(e) {
    if (!st || !ui) return;
    if (e.key === 'Escape') { e.preventDefault(); end(); return; }
    if (e.key === 'Tab') {
      var f = ui.card.querySelectorAll('button:not([disabled])');
      if (!f.length) return;
      var first = f[0], lastEl = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
      else if (!ui.card.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    }
  }

  function begin(u, layers, isReplay) {
    var steps = [];
    LAYERS.forEach(function (l) {
      if (layers.indexOf(l) < 0) return;
      STEPS.forEach(function (s) { if (s.l === l) steps.push(s); });
    });
    if (!steps.length || st) return;
    if (!isReplay) seenInPage[u.id] = true;
    st = {
      uid: u.id, steps: steps, layers: layers.slice(), i: 0, tm: 0, tm2: 0, watch: 0, replay: !!isReplay,
      tab: activeTab(), sub: activeSub(), panel: activePanel(), openedSettings: false
    };
    buildUi();
    document.body.appendChild(ui.root);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    /* لو خرج المستخدم أو انتهت جلسته أثناء الجولة نُزيلها بلا حفظ (لا تبقى فوق شاشة الدخول) */
    st.watch = setInterval(function () {
      if (!st) return;
      var c = me();
      if (!c || c.id !== st.uid) close(false);
    }, 1500);
    show(0);
  }

  /* done = true: الإنهاء/التخطي/Esc (يُحفظ «تمّت»)؛ false: إزالة بلا حفظ (خرج المستخدم) */
  function close(done) {
    if (!st) return;
    var s = st;
    clearTimeout(s.tm); clearTimeout(s.tm2); clearInterval(s.watch);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onMove, true);
    window.removeEventListener('resize', onMove);
    if (ui && ui.root.parentNode) ui.root.parentNode.removeChild(ui.root);
    ui = null; st = null;
    var u = me();
    var same = !!u && u.id === s.uid;
    if (done) {
      if (same) {
        var o = load(u);
        s.layers.forEach(function (l) { o[l] = true; });
        save(u, o);
      }
      seenInPage[s.uid] = true;
    } else if (!s.replay) {
      delete seenInPage[s.uid];
    }
    if (!same) return;                              // لا نلمس الواجهة إن لم يعد المستخدم نفسه
    try {
      var sc = byId('settings-card');
      if (s.openedSettings && sc && sc.classList.contains('open') && typeof toggleSettings === 'function') toggleSettings();
      var tab = s.tab || 'today';
      if (typeof switchTab === 'function') switchTab(tab);
      if (tab === 'today' && s.sub && typeof switchTodaySub === 'function') switchTodaySub(s.sub);
      if (s.layers.indexOf('admin') >= 0 && s.panel && typeof switchAdminSub === 'function') {
        var b = document.querySelector(pb(s.panel));
        if (b) switchAdminSub(s.panel, b);
      }
    } catch (e) { /* لا يهم */ }
  }
  function end() { close(true); }

  function replay() {
    var u = me();
    if (!u || st) return;
    try {
      if (typeof isQuizInProgress === 'function' && isQuizInProgress()) {
        if (typeof showToast === 'function') showToast('أنهِ المسابقة الحالية أولًا ثم أعد الجولة.', 'warning');
        return;
      }
    } catch (e) { /* لا يهم */ }
    begin(u, layersFor(u.role), true);
  }

  window.Onboarding = { maybeStart: maybeStart, replay: replay, _steps: STEPS };
  maybeStart();   // جلسة مستعادة: app.js يكون قد دخل التطبيق قبل تحميل هذا الملف
})();
