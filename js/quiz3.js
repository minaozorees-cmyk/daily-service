'use strict';
/* الخدمة اليومية v3.0 — مسابقة على نمط مسابقة بطرس: إصحاح بإصحاح (قراءة ← أسئلة ← حفظ) ثم الامتحان الشامل.
   • محاولة واحدة لكل إصحاح. v3.0.12: الخروج أثناء الحل يُحسب له ما أجاب عليه (غير المجاب = صفر) ويُسجَّل نتيجة نهائية للإصحاح ويُفتح الإصحاح التالي تلقائيًا؛ وإعادة الإصحاح الذي خرج منه بكود من المسؤول فقط (إصحاح واحد، مرة واحدة).
   • v3.0.19: علامة left محلية للإصحاح الذي خرج منه الخادم ← زر «معي كود» على صفه/عقدته؛ ومراجعة الإصحاحات (مرتبة) قبل تأكيد رفع المسابقة.
   • v3.0.20: عند خطأ في ملفات الرفع (JSON/حجم/دمج) تُعرض الملفات في محرّر قابل للتعديل مع موضع الخطأ وإعادة الفحص.
   • الدرجة تُحسب في السيرفر (quiz_finish). الخادم لا يرى درجة ولا تصحيحًا إلا بعد الامتحان الشامل.
   • أوفلاين: البدء/التسليم/الإلغاء تدخل طابور Sync وتُرفع فور عودة الاتصال.
   سكربت عادي يُحمَّل بعد admin21.js ويستبدل دوال app.js بالإسناد على window (نفس أسلوب admin15/16). */
(function () {
  const LS = 'ds_v3_quiz', REV = 'ds_v3_review';
  const PER_CH = 15, FINAL_N = 30, DEF_Q = 30, DEF_TL = 60;
  const TYPES = ['🔍', '💭', '🧩', '🏛', '🎭', '⚡', '🏆'];
  const ERR = {
    NEED_CODE: 'هذا الإصحاح استُهلكت محاولته. اطلب كودًا من المسؤول.', CLOSED: 'الإصحاح غير مفتوح الآن. اطلب كودًا من المسؤول.',
    NOT_YET: 'أكمل الإصحاح السابق أولًا.', BAD_CODE: 'الكود غير صحيح لهذا الإصحاح أو لهذا الحساب.', CODE_USED: 'هذا الكود استُعمل من قبل.',
    CODE_EXPIRED: 'انتهت مدة الكود. اطلب كودًا جديدًا.', STALE_CONTEST: 'تحدّثت المسابقة. حدّث الصفحة ثم أعد المحاولة.',
    CANCELLED: 'أُلغيت هذه المحاولة.', MOVED_TO_V3: 'هذه النسخة قديمة. حدّث التطبيق.'
  };
  let CM = null, cmFail = false, cmLoading = false, codeTyped = {};
  let leftNotice = false, view = 'home', Q = null, readStep = null, pendingCode = null, timerId = null, tickT = 0, reviewBusy = false, busy = false;

  /* ---------- أدوات ---------- */
  const el = () => $('quiz-container');
  const esc = (s) => escapeHtml(String(s == null ? '' : s));
  const ar = (n) => String(n);   /* v3.0.8: أرقام إنجليزية (الاسم قديم) */
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const me = () => getCurrentUser();
  function contest() { const c = getStore(STORE.contest, null); return c && !Array.isArray(c) && c.v === 3 && Array.isArray(c.chapters) ? c : null; }
  const timing = (c) => ({ q: (function () { const s = getStore(STORE.schedule, DEFAULT_SCHEDULE) || {}; const v = parseInt(s.timer, 10); return isNaN(v) ? DEF_Q : Math.max(0, v); })(), tl: c && c.timing && c.timing.tl != null ? Math.max(0, parseInt(c.timing.tl, 10) || 0) : DEF_TL });
  const stepLabel = (c, s) => (s === 0 ? 'الامتحان الشامل' : c.chapters[s - 1].book + ' — إصحاح ' + ar(c.chapters[s - 1].num));
  const pool = (c, s) => (s === 0 ? (c.final || []) : c.chapters[s - 1].qs || []);

  function ls() {
    const u = me(), cid = Sync.serverCid() || '';
    const s = getStore(LS, null);
    if (s && u && s.uid === u.id && s.cid === cid) return s;
    return { uid: u ? u.id : '', cid: cid, steps: {}, active: null };
  }
  const lsSave = (s) => setStore(LS, s);
  const srv = () => { const s = getStore('ds_v3_state', null); return s && s.cid === Sync.serverCid() ? s : { steps: [], codes: [], final_done: false }; };
  function info(step) {
    const L = ls().steps[step] || {}, S = (srv().steps || []).find((x) => x.step === step) || {};
    return { done: !!(S.has_done || L.done), used: (S.attempts | 0) > 0 || !!L.used, state: S.state || 'open' };
  }
  function codeFor(step) {
    const now = Sync.nowMs();
    return (srv().codes || []).find((k) => k.step === step && Date.parse(k.expires_at) > now) || null;
  }
  function prevDone(c, step) {
    if (step === 1) return true;
    if (step === 0) { for (let i = 1; i <= c.chapters.length; i++) if (!info(i).done) return false; return true; }
    return info(step - 1).done;
  }
  /* done | retry | locked | needcode | closed | ready */
  function status(c, step) {
    const i = info(step);
    if (i.done) return codeFor(step) ? 'retry' : 'done';
    if (!prevDone(c, step)) return 'locked';
    if (i.used) return 'needcode';
    if (i.state !== 'open' && !codeFor(step)) return 'closed';
    return 'ready';
  }
  const isLeft = (step) => !!((ls().steps[step] || {}).left);   /* v3.0.19: خرج من الإصحاح (على هذا الجهاز) */
  const finalDone = () => !!srv().final_done || !!(ls().steps[0] || {}).done;

  function stopTimer() { if (timerId) { clearInterval(timerId); timerId = null; } }

  /* ---------- الشاشة الرئيسية ---------- */
  function renderHome() {
    const box = el(); if (!box) return;
    const w = contestWindow();
    if (w.state === 'none') { box.innerHTML = '<p class="results-empty">لا توجد مسابقة حالية. تابع إعلان المسؤول.</p>'; return; }
    if (w.state === 'not_started') { box.innerHTML = '<p class="results-empty">المسابقة لم تبدأ بعد.</p>'; return; }
    const c = contest();
    if (!c) { box.innerHTML = '<p class="results-empty">لا توجد أسئلة حاليًا.</p>'; return; }
    if (finalDone()) return renderDone(c);
    const n = c.chapters.length, doneN = c.chapters.filter((x, i) => info(i + 1).done).length;
    const useMap = !!CM && !cmFail;
    if (!CM && !cmFail) loadCM();
    const rows = [];
    if (!useMap) for (let s = 1; s <= n; s++) rows.push(row(c, s));
    if (!useMap) rows.push(row(c, 0));   /* v3.0.23: الشامل داخل الخريطة؛ الصف القديم احتياطي فقط */
    const books = c.chapters.map((x) => x.book).filter((b, i, a) => b && a.indexOf(b) === i);
    const mapBox = useMap ? `<div class="q3-map">${CM.html(books.length === 1 ? books[0] : 'المسابقة', { verses: false, back: false })}</div>` : '';
    const pend = Sync.pendingCount() > 0;
    box.innerHTML = `
      <div class="q3-prog"><div class="q3-prog-top"><span>تقدّمك في المسابقة</span><strong>${ar(doneN)} / ${ar(n)} إصحاح</strong></div>
        <div class="quiz-progress-bar"><div class="quiz-progress-fill" style="width:${Math.round((doneN / n) * 100)}%"></div></div></div>
      ${pend ? '<div class="sched-note">⏳ بعض إجاباتك محفوظة على جهازك وستُرسل فور عودة الاتصال.</div>' : ''}
      ${rejBanner()}
      ${mapBox}
      <div class="q3-rules">محاولة واحدة لكل إصحاح · لو خرجت من المسابقة أثناء الأسئلة (بالانتقال لتبويب آخر أو مغادرة التطبيق) تُحسب درجتك على ما أجبت عليه ويُغلق الإصحاح ويُفتح لك التالي · لن تظهر درجتك إلا بعد الامتحان الشامل.</div>
      ${rows.join('')}
      ${manualHtml()}`;
    if (useMap) {
      const root = box.querySelector('.cm');
      /* الخريطة تقيس أبعادها وقت البدء: لو التبويب مخفي (يُرسم في الخلفية) ننتظر حتى يظهر فعلًا */
      const start = () => CM.init(root, {
        key: (me() ? me().id : '') + '|' + (Sync.serverCid() || ''),
        chapters: mapData(contest() || c),
        verify: mapVerify,
        unlock: () => {},
        reload: async () => mapData(contest() || c),
        open: (step) => { const cd = codeTyped[step] || null; delete codeTyped[step]; window.q3Go(step, cd); },
        resumable: () => false
      });
      if (root) {
        if (root.clientWidth > 0 && root.clientHeight > 0) start();
        else if (typeof ResizeObserver === 'function') {
          const ro = new ResizeObserver(() => {
            if (!root.isConnected) { ro.disconnect(); return; }
            if (root.clientWidth > 0 && root.clientHeight > 0) { ro.disconnect(); start(); }
          });
          ro.observe(root);
        } else start();
      }
      bindMap();
    }
  }
  /* ---------- v3.0.9: خريطة الإصحاحات (js/chmap.js، تُحمَّل عند الحاجة؛ لو فشل التحميل تبقى قائمة الصفوف) ---------- */
  function loadCM() {
    if (CM || cmLoading || cmFail) return;
    cmLoading = true;
    let u; try { u = new URL('js/chmap.js?v=' + String(typeof APP_VERSION === 'string' ? APP_VERSION : '').replace(/^v/, ''), document.baseURI).href; } catch (e) { cmFail = true; cmLoading = false; return; }
    import(u).then((m) => { CM = m; cmLoading = false; if (view === 'home' && !Q && el() && el().isConnected) renderHome(); })
      .catch(() => { cmFail = true; cmLoading = false; if (view === 'home' && !Q && el() && el().isConnected) renderHome(); });
  }
  /* حالة الصف في q3 ← شكل بيانات الخريطة. step = رقم الخطوة (1..n)؛ num = رقم الإصحاح للعرض */
  function mapData(c) {
    const arr = c.chapters.map((ch, i) => {
      const s = i + 1, st = status(c, s), k = codeFor(s), sr = (srv().steps || []).find((x) => x.step === s) || {};
      const o = { step: s, num: ch.num, sub: ch.book || '', lock: null, first: null, attempts: (sr.attempts | 0) || (info(s).used ? 1 : 0) };
      const typed = !!codeTyped[s] && !info(s).done;
      if (st === 'done' || st === 'retry') {
        o.first = { score: null, total: null };
        o.msg = st === 'retry' ? 'تم الحفظ — فُتحت لك محاولة إعادة. تُحتسب آخر نتيجة مكتملة.' : 'تم الحفظ. تظهر الدرجة بعد الامتحان الشامل.';
        if (st === 'retry') o.cta = ' 🔁 إعادة بالكود';
        else if (isLeft(s)) { o.left = true; o.msg = 'خرجت من هذا الإصحاح فحُسبت درجتك على ما أجبت عليه. لإعادته اضغط «معي كود» واكتب الكود من المسؤول.'; }
      } else if (st === 'locked') {
        o.lock = { why: 'before' }; o.noCode = true; o.msg = 'يُفتح بعد إنهاء الإصحاح السابق.';
      } else if (st === 'needcode' || st === 'closed') {
        if (k || typed) { o.cta = ' 🔑 كود جاهز — ابدأ'; o.msg = 'معك كود فتح لهذا الإصحاح. محاولة واحدة.'; }
        else if (st === 'needcode') { o.lock = { why: 'after' }; o.msg = 'استُهلكت المحاولة. يلزم كود من المسؤول.'; }
        else if (sr.state === 'upcoming') { o.lock = { why: 'before' }; o.msg = 'لم يُفتح هذا الإصحاح بعد. إن كان معك كود من المسؤول فاستخدمه.'; }
        else { o.lock = { why: 'after' }; o.msg = 'أُغلق هذا الإصحاح. إن كان معك كود من المسؤول فاستخدمه.'; }
      }
      return o;
    });
    arr.push(finalNode(c));
    return arr;
  }
  /* v3.0.23: الامتحان الشامل كعقدة أخيرة في الخريطة (step: 0). نفس منطق status(c, 0) المستعمل في الصف القديم */
  function finalNode(c) {
    const st = status(c, 0), k = codeFor(0), sr = (srv().steps || []).find((x) => x.step === 0) || {};
    const typed = !!codeTyped[0] && !info(0).done;
    const o = { step: 0, num: 0, final: true, sub: 'أسئلة من كل الإصحاحات', lock: null, first: null, attempts: (sr.attempts | 0) || (info(0).used ? 1 : 0) };
    if (st === 'done' || st === 'retry') {
      o.first = { score: null, total: null }; o.msg = 'تم الحفظ.';
      if (st === 'retry') o.cta = ' 🔁 إعادة بالكود';
    } else if (st === 'locked') {
      o.lock = { why: 'before' }; o.noCode = true; o.msg = 'يُفتح بعد إنهاء كل الإصحاحات.';
    } else if (st === 'needcode' || st === 'closed') {
      if (k || typed) { o.cta = ' 🔑 كود جاهز — ابدأ'; o.msg = 'معك كود فتح للامتحان الشامل. محاولة واحدة.'; }
      else if (st === 'needcode') { o.lock = { why: 'after' }; o.msg = 'استُهلكت المحاولة. يلزم كود من المسؤول.'; }
      else if (sr.state === 'upcoming') { o.lock = { why: 'before' }; o.msg = 'لم يُفتح الامتحان الشامل بعد. إن كان معك كود من المسؤول فاستخدمه.'; }
      else { o.lock = { why: 'after' }; o.msg = 'أُغلق الامتحان الشامل. إن كان معك كود من المسؤول فاستخدمه.'; }
    } else {
      o.cta = ' ابدأ الامتحان الشامل';
      o.msg = ar(Math.min(FINAL_N, pool(c, 0).length)) + ' سؤالًا من كل الإصحاحات. محاولة واحدة.';
    }
    return o;
  }
  async function mapVerify(step, code) {
    const v = String(code || '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (v.length !== 10) return 'bad';
    const r = await Sync.call('check_unlock_code', { p_code: v });
    if (!r.ok) return 'error';
    const d = r.data || {};
    if (!d.ok) return d.reason === 'USED' ? 'used' : d.reason === 'EXPIRED' ? 'expired' : 'bad';
    if (d.step !== step) return 'wrongstep';
    codeTyped[step] = v;
    return 'ok';
  }
  function bindMap() {
    const box = el(); if (!box || box.dataset.cmBound) return;
    box.dataset.cmBound = '1';
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a="chap"]'); if (!b) return;
      const c = contest(), s = parseInt(b.dataset.n, 10); if (!c || Q || !(s >= 0 && s <= c.chapters.length)) return;
      const k = codeFor(s), code = status(c, s) === 'ready' ? null : (k ? k.code : (codeTyped[s] || null));
      delete codeTyped[s]; window.q3Go(s, code);
    });
  }
  /* v3.0.1: خانة الكود اليدوي مشتركة بين الشاشة الرئيسية وشاشة ما بعد الشامل */
  function manualHtml() {
    return `<details class="q3-manual"><summary>لدي كود من المسؤول</summary>
        <div class="q3-manual-row"><input id="q3-code" class="form-control" dir="ltr" placeholder="XXXXX-XXXXX" autocapitalize="characters" />
        <button class="btn btn-primary btn-sm" onclick="q3UseTypedCode()">استخدام</button></div></details>`;
  }
  /* v3.0.1: بعد الشامل تبقى الإعادة بالكود ممكنة: نعرض الإصحاحات التي لها كود جاهز + خانة الكود */
  function retryBlock(c) {
    const rows = [];
    for (let s = 1; s <= c.chapters.length; s++) if (info(s).done && (codeFor(s) || isLeft(s))) rows.push(row(c, s));
    if (info(0).done && (codeFor(0) || isLeft(0))) rows.push(row(c, 0));
    return (rows.length ? '<div class="q3-rules">الإصحاحات التي خرجت منها أو فتح لك المسؤول إعادتها. تُحتسب آخر نتيجة مكتملة.</div>' + rows.join('') : '') + manualHtml();
  }
  function row(c, s) {
    const st = status(c, s), k = codeFor(s), label = esc(stepLabel(c, s));
    const map = {
      done: ['✅', 'تم الحفظ', ''], locked: ['🔒', 'يُفتح بعد إنهاء السابق', ''], closed: ['⏳', 'غير مفتوح الآن', ''],
      needcode: ['🔑', 'استُهلكت المحاولة — يلزم كود من المسؤول', ''], ready: ['📖', 'جاهز', `<button class="btn btn-primary btn-sm" onclick="q3Go(${s}, null)">ابدأ</button>`],
      retry: ['✅', 'تم الحفظ — فُتحت لك محاولة جديدة', `<button class="btn btn-gold btn-sm" onclick="q3Go(${s}, ${jsArg(k ? k.code : '')})">🔁 إعادة بالكود</button>`]
    };
    let btn = map[st][2];
    if (st === 'done' && isLeft(s)) { map.done = ['✅', 'تم الحفظ — خرجت منه. لإعادته يلزم كود من المسؤول', '']; btn = `<button class="btn btn-gold btn-sm" onclick="q3AskCode(${s})">🔑 معي كود</button>`; }
    if ((st === 'needcode' || st === 'closed') && k) btn = `<button class="btn btn-gold btn-sm" onclick="q3Go(${s}, ${jsArg(k.code)})">🔑 كود جاهز — ابدأ</button>`;
    return `<div class="q3-row q3-${st}"><span class="q3-ic">${map[st][0]}</span><div class="q3-info"><strong>${label}</strong><small>${map[st][1]}</small></div>${btn}</div>`;
  }

  /* ---------- كود يكتبه الخادم يدويًا (احتياطي؛ الأصل أن يصله تلقائيًا) ---------- */
  window.q3UseTypedCode = async function () {
    const v = ($('q3-code').value || '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (v.length !== 10) return showToast('الكود 10 خانات (أرقام وحروف A–F)', 'error');
    const r = await Sync.call('check_unlock_code', { p_code: v });
    if (!r.ok) return showToast(r.error, 'error');
    const d = r.data || {};
    if (!d.ok) return showToast(d.reason === 'USED' ? ERR.CODE_USED : d.reason === 'EXPIRED' ? ERR.CODE_EXPIRED : ERR.BAD_CODE, 'error');
    if (d.step == null) return showToast('هذا كود قديم لا يخص إصحاحًا محددًا.', 'error');
    window.q3Go(d.step, v);
  };

  /* v3.0.19: «معي كود» على صف إصحاح خرج منه الخادم (وضع القائمة): يفتح خانة الكود المشتركة */
  window.q3AskCode = function (step) {
    const d = document.querySelector('.q3-manual'); if (!d) return;
    d.open = true; const i = $('q3-code'); i && i.focus();
    const c = contest(); showToast('اكتب كود ' + (c && step ? stepLabel(c, step) : 'الإصحاح'), 'info');
    d.scrollIntoView && d.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  /* ---------- القراءة ---------- */
  window.q3Go = async function (step, code) {
    const c = contest(); if (!c || Q) return;
    readStep = step; pendingCode = code || null; view = 'read';
    const box = el();
    if (step === 0) { box.innerHTML = introHtml(c, 0); return; }
    const ch = c.chapters[step - 1];
    box.innerHTML = `<div class="q3-read"><div class="q3-read-h">📖 ${esc(stepLabel(c, step))}</div><div id="q3-text" class="q3-text">…جارٍ تحميل النص</div>${startBar()}</div>`;
    let html = '';
    try {
      if (!ch.bookId) throw new Error('nobook');
      const b = await Books.load(ch.bookId);
      const cc = b.chapters && b.chapters[String(ch.num)];
      if (!cc) throw new Error('nochap');
      html = (cc.verses || []).map((t, i) => `<p class="q3-verse"><sup>${ar(i + 1)}</sup> ${esc(t)}</p>`).join('') ||
        (cc.blocks || []).map((x) => `<h4>${esc(x.title)}</h4><p>${esc(x.text)}</p>`).join('');
    } catch (e) { html = '<p class="results-empty">تعذّر تحميل نص الإصحاح الآن. يمكنك بدء الأسئلة.</p>'; }
    const t = $('q3-text'); if (t && view === 'read') t.innerHTML = html;
  };
  function startBar() { return `<div class="q3-bar"><button class="btn btn-outline" onclick="q3Home()">رجوع</button><button class="btn btn-primary" onclick="q3Begin()">ابدأ الأسئلة ←</button></div>`; }
  function introHtml(c, s) {
    return `<div class="q3-read"><div class="q3-read-h">🏁 ${esc(stepLabel(c, s))}</div>
      <p class="q3-text">${ar(Math.min(FINAL_N, pool(c, 0).length))} سؤالًا من كل الإصحاحات. محاولة واحدة.</p>${startBar()}</div>`;
  }
  window.q3Home = function () { view = 'home'; readStep = null; pendingCode = null; renderQuiz(); };

  /* ---------- اختيار الأسئلة (من مسابقة بطرس) ---------- */
  const lvl = (q) => { const l = String(q.level || '').toLowerCase(); if (/easy|سهل/.test(l)) return 'e'; if (/med|متوسط/.test(l)) return 'm'; if (/hard|صعب/.test(l)) return 'h'; return null; };
  function pickChapter(qs) {
    const want = Math.min(PER_CH, qs.length), res = [];
    const byT = {}; qs.forEach((q) => { (byT[q.type] = byT[q.type] || []).push(q); });
    let hasTl = false;
    TYPES.forEach((t) => {
      const p = shuffle((byT[t] || []).filter((q) => !(q.events && hasTl)));
      if (p.length && res.length < want) { res.push(p[0]); if (p[0].events) hasTl = true; }
    });
    shuffle(qs).forEach((q) => { if (res.length < want && res.indexOf(q) < 0 && !(q.events && hasTl)) { res.push(q); if (q.events) hasTl = true; } });
    shuffle(qs).forEach((q) => { if (res.length < want && res.indexOf(q) < 0) res.push(q); });
    return shuffle(res);
  }
  function pickFinal(qs) {
    const want = Math.min(FINAL_N, qs.length), res = [], g = { e: [], m: [], h: [] };
    qs.forEach((q) => { const l = lvl(q); if (l) g[l].push(q); });
    ['e', 'm', 'h'].forEach((k) => shuffle(g[k]).slice(0, Math.floor(FINAL_N / 3)).forEach((q) => res.push(q)));
    shuffle(qs).forEach((q) => { if (res.length < want && res.indexOf(q) < 0) res.push(q); });
    return shuffle(res.slice(0, want));
  }
  function prep(q) {
    if (q.events) return Object.assign({}, q, { _ev: shuffle(q.events), _order: [] });
    const idx = shuffle(q.opts.map((_, i) => i));
    return Object.assign({}, q, { _opts: idx.map((i) => q.opts[i]), _map: idx });
  }

  /* ---------- بدء المحاولة ---------- */
  window.q3Begin = async function () {
    if (busy) return; busy = true;
    try {
      const c = contest(), step = readStep; if (!c || step == null) return;
      const id = Sync.uuid(), cid = Sync.serverCid(), code = pendingCode;
      let queued = false;
      if (navigator.onLine !== false) {
        if (Sync.pendingCount() > 0) { try { await Sync.flush(); } catch (e) {} }
        if (Sync.pendingCount() === 0) {
          const r = await Sync.call('quiz_start', { p_cid: cid, p_step: step, p_attempt: id, p_code: code });
          if (!r.ok && !r.offline) { showToast(ERR[r.code] || r.error, 'error'); Sync.pull(); if (r.code) q3Home(); return; }
          queued = !r.ok;
        } else queued = true;
      } else queued = true;
      if (queued) Sync.quizOp({ t: 'qstart', cid: cid, step: step, attempt: id, code: code });
      const picked = (step === 0 ? pickFinal(pool(c, 0)) : pickChapter(pool(c, step))).map(prep);
      if (!picked.length) { showToast('لا توجد أسئلة في هذا الإصحاح.', 'error'); return; }
      const s = ls(); s.steps[step] = Object.assign({}, s.steps[step], { used: true }); s.active = { id: id, step: step, ts: Date.now(), picked: picked.map((q) => q.id), answers: {} }; lsSave(s);
      Q = { id: id, step: step, qs: picked, i: 0, answers: {}, t0: Date.now(), left: 0, locked: false };
      view = 'q'; pendingCode = null;
      drawQ();
    } finally { busy = false; }
  };

  /* ---------- عرض السؤال ---------- */
  function limitFor(q) { const t = timing(contest()); return q.events ? t.tl : t.q; }
  function drawQ() {
    stopTimer();
    const q = Q.qs[Q.i], c = contest(), box = el(), total = Q.qs.length, lim = limitFor(q);
    Q.locked = false;
    let body;
    if (q.events) {
      body = `<div class="q3-tl-hint">اضغط الأحداث بترتيب حدوثها (من الأول إلى الأخير)</div><div id="q3-tl">${q._ev.map((e) => `<button class="q3-tl-item" id="q3-e${e.id}" onclick="q3Pick(${e.id})">${esc(e.text)}<span class="q3-tl-n"></span></button>`).join('')}</div>
        <div class="q3-bar"><button class="btn btn-outline btn-sm" onclick="q3TlReset()">↺ إعادة</button><button class="btn btn-primary btn-sm" id="q3-tl-ok" disabled onclick="q3TlDone()">تأكيد</button></div>`;
    } else {
      body = q._opts.map((o, i) => `<button class="quiz-option" onclick="q3Ans(${i})">${esc(o)}</button>`).join('');
    }
    box.innerHTML = `
      <div class="quiz-progress"><span>${esc(stepLabel(c, Q.step))}</span><span>${ar(Q.i + 1)} / ${ar(total)}</span></div>
      <div class="quiz-progress-bar"><div class="quiz-progress-fill" style="width:${Math.round((Q.i / total) * 100)}%"></div></div>
      ${lim ? `<div class="quiz-timer"><span id="q3-left">${ar(lim)}</span><div class="quiz-timer-track"><div class="quiz-timer-fill" id="q3-fill"></div></div></div>` : ''}
      <div class="quiz-card"><div class="q3-type">${esc(q.type || '')}</div><div class="quiz-q">${esc(q.q)}</div>${body}</div>`;
    if (lim) {
      Q.left = lim; tickT = Date.now();
      timerId = setInterval(() => {
        if (!Q || Q.locked) return;
        const rem = Math.max(0, lim - Math.floor((Date.now() - tickT) / 1000));
        const l = $('q3-left'), f = $('q3-fill');
        if (l) l.textContent = ar(rem); if (f) f.style.width = (rem / lim) * 100 + '%';
        if (rem <= 0) timeUp();
      }, 250);
    }
  }
  function record(val) {
    const q = Q.qs[Q.i]; if (val !== undefined) Q.answers[q.id] = val;
    /* v3.0.12: نحفظ الإجابات أولًا بأول على الجهاز عشان لو الصفحة اتقفلت تتحسب الدرجة عند الرجوع */
    const s = ls(); if (s.active && s.active.id === Q.id) { s.active.answers = Q.answers; lsSave(s); }
  }
  function next() {
    stopTimer();
    if (Q.i + 1 < Q.qs.length) { Q.i++; drawQ(); } else finish();
  }
  function timeUp() { if (!Q || Q.locked) return; Q.locked = true; stopTimer(); showToast('انتهى الوقت', 'warning'); next(); }
  window.q3Ans = function (i) {
    if (!Q || Q.locked) return; Q.locked = true; stopTimer();
    record(Q.qs[Q.i]._map[i]);                     // نخزّن رقم الخيار الأصلي لا المعروض
    document.querySelectorAll('#quiz-container .quiz-option').forEach((b, k) => b.classList.toggle('selected', k === i));
    setTimeout(next, 250);
  };
  window.q3Pick = function (id) {
    if (!Q || Q.locked) return; const q = Q.qs[Q.i];
    if (q._order.indexOf(id) >= 0) return;
    q._order.push(id);
    const b = $('q3-e' + id); b.classList.add('picked'); b.querySelector('.q3-tl-n').textContent = ar(q._order.length);
    $('q3-tl-ok').disabled = q._order.length !== q._ev.length;
  };
  window.q3TlReset = function () {
    if (!Q || Q.locked) return; const q = Q.qs[Q.i]; q._order = [];
    document.querySelectorAll('#q3-tl .q3-tl-item').forEach((b) => { b.classList.remove('picked'); b.querySelector('.q3-tl-n').textContent = ''; });
    $('q3-tl-ok').disabled = true;
  };
  window.q3TlDone = function () {
    if (!Q || Q.locked) return; const q = Q.qs[Q.i];
    if (q._order.length !== q._ev.length) return;
    Q.locked = true; stopTimer(); record(q._order.slice()); next();
  };

  /* ---------- التسليم والإلغاء ---------- */
  function finish() {
    const done = Q, s = ls();
    try { if (window.Support) Support.note('quiz-finish', 'step ' + done.step); } catch (e) { /* */ }
    Sync.quizOp({ t: 'qdone', attempt: done.id, step: done.step, picked: done.qs.map((q) => q.id), answers: done.answers, secs: Math.round((Date.now() - done.t0) / 1000) });
    s.steps[done.step] = Object.assign({}, s.steps[done.step], { done: true, used: true, left: false }); s.active = null; lsSave(s);
    Q = null; view = 'saved'; setStore(REV, null);   // v3.0.1: نتيجة محفوظة قد تتغيّر بإعادة بعد الشامل
    const c = contest(), box = el(), isFinal = done.step === 0;
    box.innerHTML = `<div class="q3-saved"><div class="q3-saved-ic">✅</div><h3>تم حفظ إجاباتك</h3>
      <p id="q3-sync">${Sync.pendingCount() ? '⏳ ستُرسل للمسؤول فور توفر الاتصال.' : '📤 أُرسلت للمسؤول.'}</p>
      <p class="q3-note">${isFinal ? 'سيظهر لك التصحيح والدرجة بعد لحظات.' : 'الدرجة تظهر بعد الامتحان الشامل.'}</p>
      <button class="btn btn-primary" onclick="q3Home()">متابعة</button></div>`;
    haptic && haptic([30, 40, 30]);
    setTimeout(() => { const p = $('q3-sync'); if (p && view === 'saved') p.textContent = Sync.pendingCount() ? '⏳ ستُرسل للمسؤول فور توفر الاتصال.' : '📤 أُرسلت للمسؤول.'; }, 1500);
    setTimeout(() => { Sync.pull(); }, 800);
  }
  /* v3.0.12: الخروج يُسلِّم المحاولة بما أُجيب عليه (غير المجاب = صفر) فتُحسب نتيجة نهائية للإصحاح ويُفتح التالي.
     الإصحاح الذي خرج منه يبقى «مستهلَك» فلا يعود إلا بكود من المالك. (الدرجة يحسبها السيرفر في quiz_finish كالمعتاد) */
  function cancelActive(msg, silent) {
    stopTimer();
    const s = ls(), a = s.active;
    if (!a) { Q = null; return; }
    try { if (window.Support) Support.note('quiz-leave', 'step ' + a.step + (silent ? ' (خروج من التطبيق)' : ' (تبويب)')); } catch (e) { /* */ }
    const picked = Q ? Q.qs.map((q) => q.id) : a.picked, answers = Q ? Q.answers : (a.answers || {});
    if (!Array.isArray(picked) || !picked.length) {      /* محاولة قديمة بلا أسئلة محفوظة: نلغيها كما كان */
      Sync.quizOp({ t: 'qcancel', attempt: a.id });
      s.active = null; s.steps[a.step] = Object.assign({}, s.steps[a.step], { used: true }); lsSave(s);
      Q = null; view = 'home'; if (silent && !msg) leftNotice = true;
      if (!silent) { showToast(msg || LEFT_MSG, 'warning'); renderQuiz(); }
      return;
    }
    const secs = Q ? Math.round((Date.now() - Q.t0) / 1000) : Math.max(0, Math.round((Date.now() - (a.ts || Date.now())) / 1000));
    Sync.quizOp({ t: 'qdone', attempt: a.id, step: a.step, picked: picked, answers: answers, secs: secs });
    s.active = null; s.steps[a.step] = Object.assign({}, s.steps[a.step], { done: true, used: true, left: true }); lsSave(s);
    setStore(REV, null);
    leftStep = a.step;
    Q = null; view = 'home';
    if (silent && !msg) leftNotice = true;
    if (!silent) { showToast(msg || leftText(), 'warning'); renderQuiz(); }
    setTimeout(() => { Sync.pull(); }, 800);
  }
  const LEFT_MSG = 'أُلغيت المحاولة لأنك غادرت الصفحة. يلزم كود من المسؤول للإعادة.';
  let leftStep = null;
  function leftText() {
    return leftStep === 0 ? 'خرجت من الامتحان الشامل فتم حساب درجتك على ما أجبت عليه وانتهت المسابقة. لإعادته يلزم كود من المسؤول.'
      : 'خرجت من الإصحاح فتم حساب درجتك على ما أجبت عليه وأُغلق، وفُتح لك الإصحاح التالي. لإعادة هذا الإصحاح يلزم كود من المسؤول.';
  }
  /* الخروج من التطبيق/التبويب أثناء الحل ← إلغاء (كما في مسابقة بطرس) */
  document.addEventListener('visibilitychange', () => { if (document.hidden && Q) cancelActive(null, true); else if (!document.hidden && !Q) { if (leftNotice) { leftNotice = false; showToast(leftText(), 'warning'); } renderQuiz(); } });
  /* الانتقال لتبويب آخر داخل التطبيق أثناء الحل ← إلغاء (بعد تأكيد حتى لا تُلغى بلمسة خاطئة) */
  const _switchTab = window.switchTab;
  window.switchTab = function (name) {
    if (Q && name !== 'contest') {
      if (!window.confirm('الانتقال لتبويب آخر يعني خروجك من الإصحاح: تُحسب درجتك على ما أجبت عليه ويُغلق الإصحاح ولا يعود إلا بكود من المسؤول، ويُفتح لك التالي. هل تريد الخروج؟')) return;
      cancelActive(null, false);
    }
    return _switchTab.apply(this, arguments);
  };
  window.addEventListener('pagehide', () => { if (Q) cancelActive(null, true); });
  /* صفحة اتقفلت أثناء الحل: نلغي المحاولة المعلّقة عند أول تشغيل */
  function recoverActive() {
    const s = ls();
    if (s.active && !Q) { cancelActive(null, true); setTimeout(() => { showToast(leftText(), 'warning'); leftNotice = false; renderQuiz(); }, 600); }
  }

  /* ---------- بعد الامتحان الشامل: الدرجات والتصحيح ---------- */
  async function renderDone(c) {
    const box = el(); view = 'done';
    const cached = getStore(REV, null);
    if (cached && cached.cid === Sync.serverCid() && cached.uid === (me() || {}).id) return paintReview(c, cached);
    if (Sync.pendingCount() > 0) { box.innerHTML = '<div class="q3-saved"><div class="q3-saved-ic">⏳</div><h3>إجاباتك محفوظة</h3><p>ستظهر النتيجة فور وصولها للسيرفر.</p></div>'; return; }
    box.innerHTML = '<p class="results-empty">…جارٍ تحميل النتيجة</p>';
    if (reviewBusy) return; reviewBusy = true;
    const r = await Sync.call('quiz_review', { p_cid: Sync.serverCid() });
    reviewBusy = false;
    if (!r.ok) { box.innerHTML = `<p class="results-empty">${esc(r.error)}</p><div style="text-align:center"><button class="btn btn-outline btn-sm" onclick="q3Home()">إعادة المحاولة</button></div>`; return; }
    const d = Object.assign({ cid: Sync.serverCid(), uid: (me() || {}).id }, r.data);
    setStore(REV, d);
    if (view === 'done') paintReview(c, d);
  }
  function itemHtml(it, n) {
    const q = it.q, mine = it.mine; let ok = false, ans;
    if (q.events) {
      const right = q.events.slice().sort((a, b) => a.correctOrder - b.correctOrder);
      ok = Array.isArray(mine) && mine.length === right.length && right.every((e, i) => e.id === mine[i]);
      const txt = (id) => (q.events.find((e) => e.id === id) || {}).text || '—';
      ans = `<div>الترتيب الصحيح: ${right.map((e) => esc(e.text)).join(' ← ')}</div>${ok ? '' : `<div class="q3-mine">ترتيبك: ${Array.isArray(mine) ? mine.map((i) => esc(txt(i))).join(' ← ') : 'لم تُجب'}</div>`}`;
    } else {
      ok = typeof mine === 'number' && mine === q.ans;
      ans = `<div>الصحيح: ${esc(q.opts[q.ans])}</div>${ok ? '' : `<div class="q3-mine">إجابتك: ${typeof mine === 'number' ? esc(q.opts[mine]) : 'لم تُجب'}</div>`}`;
    }
    return `<div class="q3-rev ${ok ? 'ok' : 'bad'}"><div class="q3-rev-q">${ar(n)}. ${esc(q.q)}</div>${ans}${q.ref ? `<small>📖 ${esc(q.ref)}</small>` : ''}</div>`;
  }
  /* v3.0.16: شاشة النهاية بتصميم الصورة (كبسولة اسم المسابقة · كأس SVG · النتيجة والحلقة · صفوف الأجزاء · «لدي كود») */
  const I_BOOK = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6.5C10.3 5.2 8 4.6 4.5 4.8v12.7c3.5-.2 5.8.4 7.5 1.7 1.7-1.3 4-1.9 7.5-1.7V4.8c-3.5-.2-5.8.4-7.5 1.7Z"/><path d="M12 6.5v12.7"/></svg>';
  const I_STAR = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3.6 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 17l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8Z"/></svg>';
  const I_CHEV = '<svg class="q3-step-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  function paintReview(c, d) {
    const pct = d.total_total ? Math.round((d.total_score / d.total_total) * 100) : 0;
    const msg = pct >= 90 ? 'رائع! أحسنت صنعًا' : pct >= 70 ? 'أحسنت، استمر' : pct >= 50 ? 'جيد، وتقدر تتحسن' : 'شكرًا لمشاركتك';
    const lvl = pct >= 80 ? 'hi' : pct >= 50 ? 'mid' : 'lo';
    const title = c && c.title ? String(c.title) : '';
    el().innerHTML = `<div class="q3-fin">
        <div class="q3-final">
          ${title ? `<div class="q3-final-pill"><span aria-hidden="true">🏆</span><span class="q3-final-pill-t">${esc(title)}</span></div>` : ''}
          <img class="q3-final-img" src="img/trophy-celebrate.svg" alt="" />
          <h3>أنهيت المسابقة! <span aria-hidden="true">🎉</span></h3>
          <div class="q3-final-res">
            <div class="q3-final-sc">
              <b class="q3-final-num" dir="ltr">${ar(d.total_score)} / ${ar(d.total_total)}</b>
              <span class="q3-final-lbl">النتيجة النهائية</span>
              <span class="q3-final-badge">${msg}</span>
            </div>
            <div class="q3-ring q3-${lvl}" style="--p:${pct}" role="img" aria-label="${ar(pct)}%"><div class="q3-ring-in"><b dir="ltr">${ar(pct)}%</b></div></div>
          </div>
        </div>
        <div class="q3-steps">
        ${(d.steps || []).map((s) => `<details class="q3-step"><summary><span class="q3-step-ic ${s.step === 0 ? 'star' : ''}">${s.step === 0 ? I_STAR : I_BOOK}</span><span class="q3-step-t">${esc(s.title)}</span><b class="q3-step-s" dir="ltr">${ar(s.score)} / ${ar(s.total)}</b>${I_CHEV}</summary>${(s.items || []).map((it, i) => itemHtml(it, i + 1)).join('')}</details>`).join('')}
        </div>
        ${retryBlock(c)}
      </div>`;
  }

  /* ---------- نقاط الدخول التي يستدعيها app.js ---------- */
  window.renderQuiz = function () { if (Q) return; if (view === 'read' && readStep != null) return; if (view === 'saved') return; if (view !== 'done') view = 'home'; renderHome(); };
  window.isQuizInProgress = function () { return !!Q; };
  window.resetQuizState = function () { if (Q) cancelActive('خروج', true); stopTimer(); if (view === 'q') view = 'home'; const rb = $('quiz-result-box'); if (rb) rb.style.display = 'none'; };

  /* ============================================================
     v3.0.39: إجابات متأخرة/مرفوضة. لو رفض السيرفر البدء أو التسليم (٤xx) لا تضيع الإجابات:
     • تُحفظ نسخة على الجهاز (ds_v3_rejected) وتبقى ظاهرة في رسالة ثابتة بدل toast عابر.
     • يُبلَّغ المسؤول (quiz_late_report) فيظهر له في لوحة النتائج ويُولّد كودًا.
     • بعد وصول الكود يرسل الخادم إجاباته المحفوظة بالكود (بدء جديد بالكود ثم تسليم بنفس الإجابات).
     ============================================================ */
  const RJ = 'ds_v3_rejected', RJ_TTL = 30 * 86400000;
  const REJ_CLOSED = 'انتهى وقت المسابقة. إجاباتك محفوظة لكن لم تُقبل. برجاء طلب كود من المسؤول.';
  function rejAll() { const a = getStore(RJ, []); return Array.isArray(a) ? a : []; }
  function rejSave(a) { const t = Date.now(); setStore(RJ, a.filter((x) => x && t - (x.at || t) < RJ_TTL).slice(-20)); }
  function rejKeep(op, msg, k) {
    if (k === 'CANCELLED' || msg.indexOf('CANCELLED') >= 0) return null;
    const u = me(); if (!u || !op.attempt) return null;
    const all = rejAll();
    let r = all.find((x) => x.id === op.attempt && x.uid === u.id);
    const fresh = !r;
    if (!r) { r = { id: op.attempt, uid: u.id, cid: op.cid || Sync.serverCid() || '', step: op.step, reason: k || 'REJECTED', at: Date.now(), picked: null, answers: null, secs: 0, reported: false, tries: 0 }; all.push(r); }
    if (op.t === 'qstart') { if (op.cid) r.cid = op.cid; r.step = op.step; if (k) r.reason = k; }
    else { r.step = op.step; r.picked = Array.isArray(op.picked) ? op.picked : []; r.answers = op.answers || {}; r.secs = op.secs || 0; if ((!r.reason || r.reason === 'REJECTED') && k) r.reason = k; }
    rejSave(all);
    return { rec: r, fresh: fresh };
  }
  const rejText = (r) => (r.reason === 'CLOSED' ? REJ_CLOSED : 'لم تُقبل إجاباتك: ' + (ERR[r.reason] || 'رفضها السيرفر.') + ' إجاباتك محفوظة على جهازك.');
  function rejMine() {
    const u = me(), cid = Sync.serverCid();
    return rejAll().filter((r) => u && r.uid === u.id && r.cid === cid && Array.isArray(r.picked) && r.picked.length);
  }
  function rejBanner() {
    const list = rejMine(); if (!list.length) return '';
    const c = contest();
    return '<div class="q3-rej" role="alert">' + list.map((r) => {
      const k = codeFor(r.step), lbl = c && r.step <= c.chapters.length ? stepLabel(c, r.step) : '';
      return `<div class="q3-rej-item"><b>⚠️ ${esc(lbl)}</b>${esc(rejText(r))}
        <div class="q3-rej-row"><input class="form-control" dir="ltr" autocomplete="off" inputmode="text" placeholder="الكود" data-rejcode="${esc(r.id)}" value="${k ? esc(k.code) : ''}">
        <button type="button" class="btn btn-primary btn-sm" data-id="${esc(r.id)}" onclick="q3RejSend(this.dataset.id)">📤 أرسل إجاباتي المحفوظة</button>
        <button type="button" class="btn btn-outline btn-sm" data-id="${esc(r.id)}" onclick="q3RejDrop(this.dataset.id)">حذف النسخة</button></div></div>`;
    }).join('') + '</div>';
  }
  window.q3RejSend = function (id, autoCode) {
    const u = me(); if (!u) return;
    const all = rejAll(), r = all.find((x) => x.id === id && x.uid === u.id);
    if (!r || !Array.isArray(r.picked) || !r.picked.length) return;
    const inp = document.querySelector('[data-rejcode="' + id + '"]');
    let code = String(autoCode || (inp && inp.value) || '').replace(/[\s-]/g, '').toUpperCase();
    if (!code) { const k = codeFor(r.step); if (k) code = String(k.code || '').toUpperCase(); }
    if (!code && autoCode !== '') return showToast('اكتب الكود الذي أعطاك إياه المسؤول أولًا.', 'error');
    rejSave(all.filter((x) => x !== r));   // لو رُفضت مرة ثانية يحفظها خطاف الرفض من جديد
    const nid = Sync.uuid();
    Sync.quizOp({ t: 'qstart', cid: r.cid, step: r.step, attempt: nid, code: code || null });
    Sync.quizOp({ t: 'qdone', attempt: nid, step: r.step, picked: r.picked, answers: r.answers || {}, secs: r.secs || 0 });
    showToast('جارٍ إرسال إجاباتك المحفوظة…', '');
    renderQuiz(); Sync.flush();
  };
  /* v3.0.44: إرسال تلقائي للإجابات المحفوظة فور وصول كود المسؤول (كل كود يُجرَّب مرة واحدة) */
  const AT = 'ds_v3_autotried';
  function rejAuto() {
    if (!me() || Q || navigator.onLine === false || Sync.pendingCount() > 0) return;
    const tried = getStore(AT, []) || [];
    const list = rejMine().sort((a, b) => (a.step || 99) - (b.step || 99));   // الإصحاحات بالترتيب ثم الشامل (0)
    const c = contest(); if (!c) return;
    const st = (n) => (srv().steps || []).find((x) => x.step === n) || {};
    for (const r of list) {
      // لا نرسل إصحاحًا قبل قبول السابق (والشامل بعد كل الإصحاحات) حتى لا يُرفض ويضيع دور الكود
      const ready = r.step === 0 ? c.chapters.every((_, n) => st(n + 1).has_done) : (r.step === 1 || st(r.step - 1).has_done);
      if (!ready) continue;
      const k = codeFor(r.step);
      // بدون كود: فقط ما رُفض بسبب ترتيب الإصحاحات وما زال مفتوحًا؛ السيرفر هو صاحب القرار
      const free = !k && r.reason === 'NOT_YET' && st(r.step).state === 'open' && !st(r.step).attempts;
      const mark = k ? k.code : 'free:' + r.cid + ':' + r.step;
      if ((!k && !free) || tried.indexOf(mark) >= 0) continue;
      setStore(AT, tried.concat(mark).slice(-40));
      window.q3RejSend(r.id, k ? String(k.code).toUpperCase() : '');
      return;
    }
  }
  setInterval(rejAuto, 10000);

  window.q3RejDrop = function (id) {
    if (!window.confirm('حذف النسخة المحفوظة؟ لن تستطيع إرسالها بعد ذلك.')) return;
    const u = me(); rejSave(rejAll().filter((x) => !(x.id === id && u && x.uid === u.id)));
    renderQuiz();
  };
  let rejRepBusy = false;
  async function rejReport() {
    const u = me(); if (!u || rejRepBusy || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    rejRepBusy = true;
    const done = {};
    try {
      for (const r of rejAll()) {
        if (r.uid !== u.id || r.reported || (r.tries || 0) >= 5) continue;
        if (!/^c[0-9a-z]{1,12}$/.test(r.cid || '')) { done[r.id] = 'skip'; continue; }
        const res = await Sync.call('quiz_late_report', { p_cid: r.cid, p_step: r.step, p_attempt: r.id,
          p_reason: String(r.reason || 'REJECTED').replace(/[^A-Z_]/g, '').slice(0, 24) || 'REJECTED',
          p_answered: Object.keys(r.answers || {}).length, p_client_at: new Date(r.at || Date.now()).toISOString() });
        if (res.ok) done[r.id] = 'ok'; else if (res.offline) break; else done[r.id] = 'fail';
      }
    } finally {
      rejRepBusy = false;
      const ids = Object.keys(done);
      if (ids.length) rejSave(rejAll().map((x) => { if (!done[x.id]) return x; return Object.assign({}, x, done[x.id] === 'fail' ? { tries: (x.tries || 0) + 1 } : { reported: true }); }));
    }
  }
  setInterval(rejReport, 60000);
  if (typeof window !== 'undefined') window.addEventListener('online', () => setTimeout(rejReport, 2000));
  setTimeout(rejReport, 5000);

  /* خطاف Sync: نتيجة عمليات البدء/التسليم/الإلغاء من الطابور */
  Sync.hook({
    ok: function (op) { if (op.t === 'qdone') { setStore(REV, null); Sync.pull(); } },
    drop: function (op, msg) {
      const s = ls();
      const isQ = op.t === 'qstart' || op.t === 'qdone';
      if (isQ) { s.steps[op.step] = {}; lsSave(s); }
      const k = Object.keys(ERR).find((x) => msg.indexOf(x) >= 0);
      let fresh = true;   // v3.0.39: التسليم الذي يلحق بدء مرفوضًا (نفس المحاولة) لا يكرّر الرسالة
      if (isQ) { const kept = rejKeep(op, msg, k); if (kept) { fresh = kept.fresh; setTimeout(rejReport, 3000); } }
      if (op.t !== 'qcancel' && fresh) showToast(k === 'CLOSED' ? REJ_CLOSED : 'لم تُسجَّل محاولتك: ' + (k ? ERR[k] : 'رفضها السيرفر.'), 'warning');
      Sync.pull(); if (!Q) renderQuiz();
    }
  });

  /* ============================================================
     لوحة النتائج المباشرة (مسؤول/مالك): كل إصحاح على حدة + الإجمالي، والترتيب بالدرجات
     ============================================================ */
  let boardCol = 'total';
  let boardCid = null, pastBoard = null, contestList = null, listLoading = false;   // v3.0.4: null = المسابقة الحالية
  function boardData() { return boardCid ? pastBoard : getStore('ds_v3_board', null); }
  window.q3BoardCol = function (v) { boardCol = v; renderBoard(); };
  let listFailed = false;   // v3.0.5: لو فشلت القائمة (27 لم يُشغَّل مثلًا) لا نعيد المحاولة مع كل رسم
  let listForbiddenFor = ''; // v3.0.34: 403 = الحساب ليس مسؤولًا/مالكًا نشطًا في السيرفر؛ لا نعيد المحاولة ما دام الحساب/الدور كما هو
  async function loadContestList() {
    if (listLoading || listFailed) return;
    const u = me(); if (!u || (u.role !== 'admin' && u.role !== 'owner')) return;     // v3.0.34: نفس فحص الدور في باقي دوال الإدارة
    const key = u.id + ':' + u.role; if (listForbiddenFor === key) return;
    if (typeof Auth !== "undefined" && Auth.refreshBlocked && Auth.refreshBlocked()) return;           // v3.0.34: أثناء انتظار قاطع التجديد
    listLoading = true;
    const r = await Sync.call('staff_contests_list', {});
    listLoading = false;
    if (r.ok && Array.isArray(r.data)) { contestList = r.data; renderBoard(); }
    else if (r.code === 'FORBIDDEN') {
      listForbiddenFor = key;                                                          // دائم: لا إعادة كل دقيقة
      try { if (typeof Auth !== "undefined" && Auth.verify) Auth.verify(true); } catch (e) { /* يُحدَّث الدور من السيرفر فتختفي شاشات الإدارة */ }
    }
    else { listFailed = true; setTimeout(() => { listFailed = false; }, 60000); }
  }

  /* v3.0.5: تحديث مستقل للوحة (كل ٦ ثوانٍ وهي ظاهرة) بدل انتظار دورة pull الطويلة (١٥ ثانية + ٨ طلبات) */
  let boardBusy = false;
  const boardVisible = () => { const p = $('admin-sub-live'); return !!p && p.style.display !== 'none' && p.offsetParent !== null && !document.hidden; };
  async function boardFetch(force) {
    if (boardBusy || boardCid) return;                       // مسابقة سابقة: للعرض فقط
    if (force && typeof Auth !== "undefined" && Auth.resume) Auth.resume(false);   // v3.0.34: التحديث اليدوي يستأنف المحاولات
    if (!force && !boardVisible()) return;
    if (typeof Auth !== "undefined" && Auth.refreshBlocked && Auth.refreshBlocked()) return;   // v3.0.34: لا نطلب أثناء انتظار قاطع تجديد الجلسة
    const u = me(); if (!u || (u.role !== 'admin' && u.role !== 'owner')) return;
    boardBusy = true;
    try {
      const r = await Auth.rpc('staff_quiz_board', { p_cid: null });
      boardErr = !r.ok;
      if (r.ok) boardAt = Date.now();
      updateStatus();
      if (r.ok && r.data && typeof r.data === 'object') {
        const d = Object.assign({}, r.data); delete d.server_now;
        const raw = JSON.stringify(d);
        let old = null; try { old = localStorage.getItem('ds_v3_board'); } catch (e) {}
        if (raw !== old) { try { localStorage.setItem('ds_v3_board', raw); } catch (e) {} renderBoard(); }
      }
    } catch (e) { /* نتجاهل: المحاولة التالية بعد ٦ ثوانٍ */ }
    finally { boardBusy = false; }
  }
  setInterval(() => boardFetch(false), 6000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) boardFetch(false); });
  const prevSwitchLive = window.switchAdminSub;
  window.switchAdminSub = function (panel, btn) {
    const o = prevSwitchLive.apply(this, arguments);
    if (panel === 'live') { renderBoard(); boardFetch(true); arejLoad(true); }
    return o;
  };
  window.q3BoardContest = async function (v) {
    boardCol = 'total';
    if (!v) { boardCid = null; pastBoard = null; renderBoard(); return; }
    const box = $('admin-quiz-board'); if (box) box.innerHTML = '<p class="results-empty">جارٍ التحميل…</p>';
    const r = await Auth.rpc('staff_quiz_board', { p_cid: v });
    if (!r.ok) { boardCid = null; pastBoard = null; renderBoard(); showToast(r.offline ? 'يلزم اتصال بالإنترنت لعرض مسابقة سابقة.' : 'تعذّر تحميل نتائج هذه المسابقة.', 'error'); return; }
    boardCid = v; pastBoard = r.data && typeof r.data === 'object' ? r.data : null; renderBoard();
  };
  function contestPicker() {
    if (!contestList) return '';
    if (contestList.length < 2) return '';
    const ar2 = (n) => ar(n);
    return `<select class="form-control" onchange="q3BoardContest(this.value)"><option value="">المسابقة الحالية</option>${contestList.filter((x) => !x.is_current).map((x) => `<option value="${esc(x.cid)}" ${boardCid === x.cid ? 'selected' : ''}>سابقة: ${esc(x.label || x.cid)} — ${ar2(x.people)} مشارك</option>`).join('')}</select>`;
  }
  function cell(r, st) {
    const x = (r.steps || {})[st];
    if (!x) return { txt: '—', cls: 'none', v: -1 };
    if (x.score == null) return { txt: x.started ? '…' : '⛔', cls: x.started ? 'run' : 'bad', v: -1 };
    return { txt: ar(x.score) + '/' + ar(x.total), cls: 'ok', v: x.total ? x.score / x.total : 0 };
  }
  /* ---------- v3.0.11: شكل اللوحة: شريط حالة + بحث + تصفية + تبويبان، وكارت لكل مشارك فيه شبكة الإصحاحات ---------- */
  let bStage = '', bQuery = '', bDetail = false, bFilter = false, boardAt = 0, boardErr = false;
  const openRows = {};   // user_id → فتح/طي شبكة مشارك واحد (يتجاوز تبويب «تفصيل»)
  const ACC = () => { try { return Auth.getAccounts() || []; } catch (e) { return []; } };
  const accOf = (id) => ACC().find((a) => a.id === id) || null;
  const norm = (s) => String(s || '').toLowerCase().replace(/[\u064B-\u065F\u0670]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
  const stageName = (code) => { const s = (Auth.STAGE_OPTIONS || []).find((x) => x.code === code); return s ? s.label : code; };
  const isOpen = (uid) => (uid in openRows ? openRows[uid] : bDetail);
  const clearOpen = () => { Object.keys(openRows).forEach((k) => { delete openRows[k]; }); };
  window.q3BoardStage = (v) => { bStage = v; renderBoard(); };
  window.q3BoardSearch = (v) => { bQuery = v; renderOut(); };
  window.q3BoardQ = () => { bQuery = ''; const i = $('q3b-search'); if (i) i.value = ''; renderOut(); };
  window.q3BoardClear = () => { bStage = ''; bQuery = ''; renderBoard(); };
  window.q3BoardDetail = () => { bDetail = true; clearOpen(); renderBoard(); };
  window.q3BoardTotal = () => { boardCol = 'total'; bDetail = false; clearOpen(); renderBoard(); };
  window.q3BoardFilter = () => { bFilter = !bFilter; renderBoard(); };
  /* v3.0.29: زر واتساب بجوار نتيجة المشارك (مسؤول/مالك): رسالة جاهزة بنتيجته وترتيبه؛ يُفتح واتساب والمسؤول يضغط إرسال */
  window.q3BoardWa = (uid) => {
    const u = me(); if (!u || (u.role !== 'admin' && u.role !== 'owner')) return;
    const d = boardData(), r = d && (d.rows || []).find((x) => x.user_id === uid), a = accOf(uid);
    let num = String((a && a.phone) || '').replace(/\D/g, '');
    if (num.indexOf('00') === 0) num = num.slice(2); else if (num.indexOf('0') === 0) num = '20' + num.slice(1);
    if (!r || num.length < 10) return showToast('رقم التليفون غير متاح لهذا الحساب.', 'error');
    const msg = 'سلام ونعمة ' + (r.name || '') + '،\n' +
      'نتيجتك في ' + (d.title || 'المسابقة') + ': ' + r.score + ' / ' + r.total + '\n' +
      'ترتيبك: ' + r.rank + '\n' +
      'ربنا يبارك خدمتك 🙏';
    window.open('https://wa.me/' + num + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
  };
  window.q3BoardRow = (uid) => { openRows[uid] = !isOpen(uid); renderOut(); };
  window.q3BoardRefresh = () => { if (boardCid) window.q3BoardContest(boardCid); else boardFetch(true); };
  function statusInfo() {
    if (boardCid) return { s: 'past', t: 'مسابقة سابقة — للعرض فقط' };
    const t = boardAt ? new Date(boardAt).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    if ((typeof navigator !== 'undefined' && navigator.onLine === false) || boardErr) return { s: 'off', t: 'بلا اتصال' + (t ? ' · آخر تحديث ' + t : '') };
    if (!boardAt) return { s: 'wait', t: 'جارٍ التحديث…' };
    return { s: 'live', t: 'مباشر · آخر تحديث ' + t };
  }
  function updateStatus() {
    const e = $('q3b-status'); if (!e) return;
    const s = statusInfo(); e.setAttribute('data-s', s.s);
    const t = e.querySelector('span'); if (t) t.textContent = s.t;
  }
  setInterval(updateStatus, 3000);

  const I_REFRESH = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.9-3M4 5v4h4"/><path d="M4 13a8 8 0 0 0 14.9 3M20 19v-4h-4"/></svg>';
  const I_FILTER = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4-2v-4L3 5Z"/></svg>';
  const I_DOWN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const I_UP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';
  const I_DL = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>';
  const exportBtn = () => `<button type="button" class="q3g-export" id="export-results-btn" onclick="adminExportResultsXlsx()">${I_DL}<span>تصدير Excel</span></button>`;

  window.renderQuizBoard = renderBoard;
  /* v3.0.39: المسؤول/المالك يُظهر نتيجته في ترتيب الخدام أو يخفيها (المسابقة الحالية فقط). الافتراضي: مخفية عن الخدام.
     لوحة المسؤول/المالك نفسها تعرض كل الصفوف دائمًا بلا أي إخفاء. */
  function meBox(d) {
    const u = me(); if (!u || boardCid || !d) return '';
    const row = (d.rows || []).find((r) => r.user_id === u.id); if (!row) return '';
    const on = !!row.show_public;
    return `<div class="q3g-me"><button type="button" class="btn ${on ? 'btn-outline' : 'btn-primary'} btn-sm" onclick="q3BoardShowMe(${on ? 'false' : 'true'})">${on ? '🙈 أخفِ نتيجتي عن الخدام' : '👁️ أضف نتيجتي للوحة'}</button><small>${on ? 'نتيجتك ظاهرة الآن ضمن ترتيب الخدام.' : 'نتيجتك مخفية عن الخدام ولا تدخل في ترتيبهم.'}</small></div>`;
  }
  window.q3BoardShowMe = async function (v) {
    const u = me(); if (!u || (u.role !== 'admin' && u.role !== 'owner')) return;
    const r = await Sync.call('staff_board_show_me', { p_show: !!v });
    if (!r.ok) return showToast(r.offline ? r.error : 'تعذّر تغيير ظهور نتيجتك. تأكد من تشغيل ملف SQL 42 وأن لك نتيجة في المسابقة الحالية.', 'error');
    showToast(v ? 'أُضيفت نتيجتك للوحة الخدام.' : 'أُخفيت نتيجتك عن الخدام.', 'success');
    boardFetch(true);
  };
  const leadTag = (r) => { const a = accOf(r.user_id); return a && (a.role === 'admin' || a.role === 'owner') ? `<small class="q3g-vis">${r.show_public ? '👁️ ظاهرة للخدام' : '🔒 مخفية عن الخدام'}</small>` : ''; };

  /* v3.0.39: إجابات متأخرة لم يقبلها السيرفر — قائمة للمسؤول/المالك فوق اللوحة، تختفي تلقائيًا بعد قبول إصحاح الخادم */
  let arejRows = null, arejBusy = false, arejAt = 0;
  function arejHost() {
    let h = $('q3a-rej'); if (h) return h;
    const b = $('admin-quiz-board'); if (!b || !b.parentNode) return null;
    h = document.createElement('div'); h.id = 'q3a-rej'; b.parentNode.insertBefore(h, b); return h;
  }
  function arejPaint() {
    const h = arejHost(); if (!h) return;
    const rows = arejRows || [];
    if (!rows.length || boardCid) { if (h.innerHTML) h.innerHTML = ''; return; }
    const c = contest();
    h.innerHTML = `<div class="q3a-rej"><b>⚠️ إجابات متأخرة لم يقبلها السيرفر (${ar(rows.length)})</b>` + rows.map((r) => {
      const lbl = r.is_current && c && r.step <= c.chapters.length ? stepLabel(c, r.step) : 'إصحاح ' + ar(r.step);
      return `<div class="q3a-rej-item"><span>${esc(r.name || '—')} — ${esc(lbl)} · ${r.reason === 'CLOSED' ? 'بعد انتهاء الوقت' : esc(r.reason)} · ${esc(fmtOpenDate(r.at))}</span>
        ${r.is_current ? `<button type="button" class="btn btn-primary btn-sm" data-u="${esc(r.user_id)}" data-s="${esc(r.step)}" onclick="q3RejCode(this)">🔑 كود ٢٤ ساعة</button>` : ''}
        <button type="button" class="btn btn-outline btn-sm" data-id="${esc(r.id)}" onclick="q3RejDismiss(this.dataset.id)">تجاهل</button></div>`;
    }).join('') + '<small style="display:block;margin-top:8px">الكود يصل تلقائيًا لتطبيق الخادم، وعندها يرسل إجاباته المحفوظة على جهازه.</small></div>';
  }
  async function arejLoad(force) {
    if (arejBusy || boardCid) return;
    const u = me(); if (!u || (u.role !== 'admin' && u.role !== 'owner')) return;
    if (!force && (!boardVisible() || Date.now() - arejAt < 20000)) return;
    arejBusy = true;
    try {
      const r = await Sync.call('staff_quiz_rejected_list', {});
      arejAt = Date.now();
      if (r.ok && Array.isArray(r.data)) { arejRows = r.data; arejPaint(); }
    } catch (e) { /* ملف SQL 42 غير مشغّل أو انقطاع: نتجاهل */ } finally { arejBusy = false; }
  }
  window.q3RejCode = async function (btn) {
    const uid = btn.getAttribute('data-u'), st = parseInt(btn.getAttribute('data-s'), 10);
    btn.disabled = true;
    const r = await Sync.call('admin_create_unlock_code', { p_user: uid, p_step: st, p_minutes: 1440 });
    btn.disabled = false;
    if (!r.ok) return showToast(r.error, 'error');
    const d = r.data || {};
    showToast('🔑 كود ' + (d.user_name || '') + ': ' + fmtCode(d.code || '') + ' — وصل لتطبيقه تلقائيًا (صالح ٢٤ ساعة).', 'success');
    if (window.renderAdminUnlock) window.renderAdminUnlock();
  };
  window.q3RejDismiss = async function (id) {
    const r = await Sync.call('staff_quiz_rejected_dismiss', { p_attempt: id });
    if (r.ok) { arejRows = (arejRows || []).filter((x) => x.id !== id); arejPaint(); } else showToast(r.error, 'error');
  };
  setInterval(() => arejLoad(false), 20000);

  function renderBoard() {
    const box = $('admin-quiz-board'); if (!box) return;
    const d = boardData();
    if (!contestList || (!boardCid && d && d.cid && !contestList.some((x) => x.cid === d.cid))) loadContestList();
    const pick = contestPicker();
    const empty = '<p class="results-empty">لا توجد نتائج بعد — ستظهر هنا فور مشاركة أي خادم.</p>';
    if (!d || !d.cid || !(d.rows || []).length) { box.innerHTML = pick + empty + `<div class="q3g-lh q3g-lh-empty">${exportBtn()}</div>`; return; }
    const steps = d.steps || [];
    const colSel = `<select class="form-control" onchange="q3BoardCol(this.value)"><option value="total">الترتيب: الإجمالي</option>${steps.map((s) => `<option value="${s.step}" ${String(boardCol) === String(s.step) ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>`;
    const present = []; (d.rows || []).forEach((r) => { const a = accOf(r.user_id); if (a && a.stageCode && present.indexOf(a.stageCode) < 0) present.push(a.stageCode); });
    const stageSel = present.length ? `<select class="form-control" onchange="q3BoardStage(this.value)"><option value="">كل المراحل</option>${present.map((c) => `<option value="${esc(c)}" ${bStage === c ? 'selected' : ''}>${esc(stageName(c))}</option>`).join('')}</select>` : '';
    const fcount = (boardCol !== 'total' ? 1 : 0) + (bStage ? 1 : 0);
    const st = statusInfo();
    box.innerHTML = `<div class="q3g-top">
        <button type="button" class="q3g-refresh" onclick="q3BoardRefresh()" aria-label="تحديث">${I_REFRESH}</button>
        <div class="q3g-status" id="q3b-status" data-s="${st.s}"><i></i><span>${esc(st.t)}</span></div>
      </div>
      ${pick ? `<div class="q3g-pick">${pick}</div>` : ''}
      ${meBox(d)}
      <div class="q3g-searchrow">
        <input id="q3b-search" class="form-control q3g-search" type="text" placeholder="ابحث بالاسم..." value="${esc(bQuery)}" oninput="q3BoardSearch(this.value)" autocomplete="off">
        <button type="button" class="q3g-filterbtn ${bFilter || fcount ? 'on' : ''}" onclick="q3BoardFilter()" aria-expanded="${bFilter ? 'true' : 'false'}">${I_FILTER}<span>تصفية</span>${fcount ? `<em>${ar(fcount)}</em>` : ''}</button>
      </div>
      ${bFilter ? `<div class="q3b-filters q3g-fpanel">${colSel}${stageSel}</div>` : ''}
      <div class="q3g-tabs" role="tablist">
        <button type="button" role="tab" class="${bDetail ? '' : 'on'}" onclick="q3BoardTotal()">🏆 الترتيب العام</button>
        <button type="button" role="tab" class="${bDetail ? 'on' : ''}" onclick="q3BoardDetail()">📊 تفصيل</button>
      </div>
      <div id="q3b-out"></div>`;
    renderOut();
  }

  function renderOut() {
    const out = $('q3b-out'); if (!out) return;
    const d = boardData(); if (!d || !d.cid) return;
    const steps = d.steps || [], q = norm(bQuery);
    const chSteps = steps.filter((s) => s.step !== 0), nCh = chSteps.length, hasFinal = steps.some((s) => s.step === 0);
    const rows = (d.rows || []).filter((r) => {
      if (bStage) { const a = accOf(r.user_id); if (!a || a.stageCode !== bStage) return false; }
      return !q || norm(r.name).indexOf(q) !== -1;
    });
    /* المسجّلون: الخدام النشطون (بنفس الفلاتر) + كل من له محاولة */
    const ids = new Set();
    ACC().forEach((a) => { if (a.active && a.role === 'servant' && (!bStage || a.stageCode === bStage) && (!q || norm(a.name).indexOf(q) !== -1)) ids.add(a.id); });
    rows.forEach((r) => ids.add(r.user_id));
    const registered = ids.size;
    const finished = rows.filter((r) => ((r.steps || {})[0] || {}).score != null).length;
    const scored = rows.filter((r) => r.total > 0);
    const avg = scored.length ? Math.round(scored.reduce((t, r) => t + r.score / r.total, 0) / scored.length * 100) : 0;
    const band = !scored.length ? ['لا نتائج بعد', 'mid'] : avg >= 80 ? ['ممتاز', 'good'] : avg >= 50 ? ['جيد', 'mid'] : ['يحتاج دفعة', 'low'];
    const C = 2 * Math.PI * 54, dash = (C * avg / 100).toFixed(1);
    const doneOf = (r) => chSteps.filter((s) => cell(r, s.step).v >= 0).length;
    const avgDone = rows.length ? Math.round(rows.reduce((t, r) => t + doneOf(r), 0) / rows.length) : 0;

    const chips = [];
    if (bStage) chips.push(`<span class="q3b-chip">المرحلة: <b>${esc(stageName(bStage))}</b><button type="button" onclick="q3BoardStage('')" aria-label="إزالة">✕</button></span>`);
    if (q) chips.push(`<span class="q3b-chip">بحث: <b>${esc(bQuery)}</b><button type="button" onclick="q3BoardQ()" aria-label="إزالة">✕</button></span>`);
    if (chips.length) chips.push('<button type="button" class="q3b-clear" onclick="q3BoardClear()">مسح الكل</button>');

    const card = `<div class="q3b-card">
      <div class="q3b-ring"><svg viewBox="0 0 140 140" aria-hidden="true">
        <circle cx="70" cy="70" r="65" class="ticks"/><circle cx="70" cy="70" r="54" class="track"/>
        <circle cx="70" cy="70" r="54" class="arc" stroke-dasharray="${dash} ${C.toFixed(1)}" transform="rotate(-90 70 70)"/></svg>
        <div class="q3b-pct">${scored.length ? `<b>${ar(avg)}</b><small>%</small>` : '<b>—</b>'}</div></div>
      <h3>متوسط درجات الفريق</h3>
      <p class="q3b-band"><span class="${band[1]}">${band[0]}</span>${d.title ? ' — ' + esc(d.title) : ''}</p>
      <div class="q3g-pills"><span class="q3g-pill"><i class="dot gold"></i>أنهوا الامتحان الشامل: <b>${ar(finished)}</b></span><span class="q3g-pill"><i class="dot"></i>لم يُنهوه بعد: <b>${ar(Math.max(0, registered - finished))}</b></span></div>
      <p class="q3b-note">متوسط الدرجات لـ ${ar(scored.length)} مشارك (من أنهى إصحاحًا واحدًا على الأقل)</p></div>`;

    const stats = `<div class="q3g-stats">
      <div><strong>${ar(rows.length)}</strong><span>مشاركون</span></div>
      <div><strong dir="ltr">${ar(avgDone)} / ${ar(nCh)}</strong><span>متوسط الإصحاحات</span></div></div>`;

    let list, key;
    if (boardCol === 'total') { list = rows.slice().sort((a, b) => a.rank - b.rank); key = (r) => r.score; }
    else {
      list = rows.filter((r) => cell(r, boardCol).v >= 0).sort((a, b) => ((r) => (r.steps[boardCol] || {}))(b).score - ((r) => (r.steps[boardCol] || {}))(a).score || ((a.steps[boardCol] || {}).secs || 0) - ((b.steps[boardCol] || {}).secs || 0));
      key = (r) => (r.steps[boardCol] || {}).score;
    }
    /* خلية إصحاح: أخضر مكتمل (الدرجة)، أصفر جارٍ، رمادي لم يبدأ */
    const gcell = (r, s) => {
      const c = cell(r, s.step), x = (r.steps || {})[s.step] || {};
      const state = c.cls === 'ok' ? 'ok' : (x.score == null && x.started) ? 'run' : 'none';
      const txt = state === 'ok' ? c.txt : state === 'run' ? 'جاري' : '—';
      return `<div class="q3g-c ${state}" title="${esc(s.label)}"><b>${ar(s.step)}</b><span dir="ltr">${txt}</span></div>`;
    };
    let maxTot = 0; rows.forEach((r) => chSteps.forEach((s) => { const x = (r.steps || {})[s.step]; if (x && x.score != null && x.total > maxTot) maxTot = x.total; }));
    let prev = null, rk = 0;
    const html = list.map((r, i) => {
      const k = key(r); if (k !== prev) { rk = i + 1; prev = k; }
      const done = doneOf(r), pd = nCh ? Math.round(done / nCh * 100) : 0;
      const open = nCh > 0 && isOpen(r.user_id);
      const medal = rk === 1 ? '🥇' : rk === 2 ? '🥈' : rk === 3 ? '🥉' : ar(rk);
      const lead = rk === 1 && boardCol === 'total' && r.score > 0;
      let grid = '';
      if (open) {
        const f = (r.steps || {})[0], fc = cell(r, 0);
        const fstate = fc.cls === 'ok' ? 'ok' : (f && f.score == null && f.started) ? 'run' : 'none';
        grid = `<div class="q3g-sub">تفاصيل درجات الـ ${ar(nCh)} إصحاحًا</div>
          <div class="q3g-grid">${chSteps.map((s) => gcell(r, s)).join('')}</div>
          ${hasFinal ? `<div class="q3g-final ${fstate}"><b>الامتحان الشامل</b><span dir="ltr">${fstate === 'ok' ? fc.txt : fstate === 'run' ? 'جاري' : '—'}</span></div>` : ''}`;
      }
      const tog = nCh > 0 ? `<button type="button" class="q3g-tog" data-u="${esc(r.user_id)}" onclick="q3BoardRow(this.dataset.u)" aria-expanded="${open ? 'true' : 'false'}">${open ? 'إخفاء التفاصيل' + I_UP : 'عرض شبكة الدرجات (' + ar(done) + ' إصحاحًا مكتمل)' + I_DOWN}</button>` : '';
      return `<article class="q3g-card ${lead ? 'top' : ''}" style="--k:${i}">
        <div class="q3g-head"><span class="q3g-medal ${rk <= 3 ? 'm' + rk : ''}">${medal}</span>
          <div class="q3g-who">${lead ? '<span class="q3g-lead">⚡ متصدر</span>' : ''}${leadTag(r)}</div>
          <span class="q3g-score" dir="ltr">${ar(r.score)} / ${ar(r.total)}</span>
          <button type="button" class="q3g-wa" data-u="${esc(r.user_id)}" onclick="q3BoardWa(this.dataset.u)" aria-label="أرسل النتيجة واتساب" title="أرسل النتيجة واتساب">💬</button></div>
        <div class="q3g-name q3g-name-full" title="${esc(r.name || '')}">${esc(r.name || '—')}</div>
        ${nCh ? `<div class="q3g-bar"><i class="${pd >= 70 ? 'good' : pd >= 30 ? 'mid' : 'low'}" style="width:${pd}%"></i></div>
        <div class="q3g-prog">تم إنجاز ${ar(done)} من ${ar(nCh)} إصحاحًا (${ar(pd)}%)</div>` : ''}
        ${grid}${tog}</article>`;
    }).join('');
    out.innerHTML = `${chips.length ? `<div class="q3b-chips">${chips.join('')}</div>` : ''}
      ${card}
      ${boardCid ? `<p class="q3g-past">مسابقة سابقة: ${esc(d.title || d.cid)} (للعرض فقط)</p>` : ''}
      ${stats}
      <div class="q3g-lh"><h4>قائمة المشاركين (${ar(nCh)} إصحاحًا)</h4>${exportBtn()}</div>
      <div class="q3g-legend"><span><i class="ok"></i>مكتمل${maxTot ? ' (الدرجة / ' + ar(maxTot) + ')' : ''}</span><span><i class="run"></i>جاري</span><span><i class="none"></i>لم يبدأ</span></div>
      ${html || '<p class="results-empty">لا نتائج مطابقة.</p>'}`;
  }

  /* ============================================================
     أكواد الفتح لكل إصحاح (يستبدل دوال app.js بنفس المعرّفات في اللوحة)
     ============================================================ */
  function fillStepSelect() {
    const sel = $('admin-unlock-step'); if (!sel) return;
    const c = contest(), cur = sel.value;
    if (!c) { sel.innerHTML = '<option value="">— لا توجد مسابقة —</option>'; return; }
    sel.innerHTML = '<option value="">— اختر الإصحاح —</option>' + c.chapters.map((x, i) => `<option value="${i + 1}">${esc(stepLabel(c, i + 1))}</option>`).join('') + '<option value="0">الامتحان الشامل</option>';
    if (cur !== '') sel.value = cur;
  }
  window.renderAdminUnlock = async function () {
    const sel = $('admin-unlock-user'), cur = sel.value;
    const people = getAccounts().filter((a) => a.active && a.id !== (getCurrentUser() || {}).id);
    sel.innerHTML = '<option value="">— اختر الخادم —</option>' + people.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.stage ? ' — ' + esc(a.stage) : ''}</option>`).join('');
    if (people.some((a) => a.id === cur)) sel.value = cur;
    fillStepSelect();
    const list = $('admin-unlock-list');
    const r = await Sync.call('admin_list_unlock_codes', {});
    if (!r.ok) { list.innerHTML = `<p style="text-align:center;color:var(--text-muted)">${esc(r.error)}</p>`; return; }
    const rows = Array.isArray(r.data) ? r.data : [], c = contest();
    const lbl = { active: '<span class="badge badge-green">فعّال</span>', used: '<span class="badge badge-gold">مستعمل</span>', expired: '<span class="badge badge-red">منتهي</span>' };
    list.innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>الخادم</th><th>الإصحاح</th><th>الكود</th><th>الحالة</th><th>ينتهي</th><th></th></tr></thead><tbody>` +
      rows.map((k) => `<tr><td>${esc(k.user_name)}</td><td>${c && k.step != null && k.step <= c.chapters.length ? esc(stepLabel(c, k.step)) : '—'}</td><td dir="ltr"><strong>${esc(fmtCode(k.code))}</strong></td><td>${lbl[k.state] || ''}</td>
        <td>${esc(fmtOpenDate(k.expires_at))}${k.state === 'active' ? `<div style="font-size:.74rem;color:var(--text-muted)">${esc(fmtRemaining(k.expires_at))}</div>` : ''}</td>
        <td>${k.state === 'active' ? `<button class="btn btn-outline btn-sm" onclick="adminRevokeUnlock(${jsArg(k.id)})">إلغاء</button>` : ''}</td></tr>`).join('') + '</tbody></table></div>'
      : '<p style="text-align:center;color:var(--text-muted);padding:14px">لم تُولَّد أكواد لهذه المسابقة بعد.</p>';
  };
  window.adminCreateUnlock = async function () {
    if (!requireRole('admin', 'owner')) return;
    const uid = $('admin-unlock-user').value, st = $('admin-unlock-step').value;
    if (!UUID_RE.test(uid)) return showToast('اختر الخادم أولًا', 'error');
    if (st === '') return showToast('اختر الإصحاح', 'error');
    const mins = readUnlockMinutes();
    const r = await Sync.call('admin_create_unlock_code', { p_user: uid, p_step: parseInt(st, 10), p_minutes: mins });
    if (!r.ok) return showToast(r.error, 'error');
    const d = r.data || {}, box = $('admin-unlock-new');
    box.innerHTML = `🔑 أُرسل الكود إلى تطبيق <strong>${esc(d.user_name || '')}</strong> (يظهر له زر «كود جاهز» خلال دقيقة، أو فورًا عند فتح المسابقة).<br>
      <span dir="ltr" style="letter-spacing:1px">${esc(fmtCode(d.code || ''))}</span> — صالح ${esc(fmtDuration(mins))}، لمرة واحدة، لهذا الإصحاح فقط.`;
    box.style.display = '';
    window.renderAdminUnlock();
  };

  /* ============================================================
     رفع أسئلة المالك: يقبل صيغة مسابقة بطرس ويحوّلها إلى v3 مع معاينة قبل الرفع
     ============================================================ */
  let staged = null;
  function normQ(raw, id, errs, where) {
    const q = { id: id, type: String(raw.type || '').trim(), q: String(raw.q || '').trim(), level: raw.level ? String(raw.level).trim() : undefined, ref: raw.ref ? String(raw.ref).trim() : undefined };
    if (!q.q) { errs.push(where + ': سؤال بلا نص'); return null; }
    if (raw.isTimeline || Array.isArray(raw.events)) {
      const ev = raw.events;
      if (!Array.isArray(ev) || ev.length < 2 || ev.length > 8) { errs.push(where + ': سؤال ترتيب يحتاج من 2 إلى 8 أحداث'); return null; }
      const ords = ev.map((e) => parseInt(e.correctOrder, 10)).sort((a, b) => a - b);
      if (ords.some((o, i) => o !== i + 1)) { errs.push(where + ': correctOrder يجب أن يكون 1..' + ev.length + ' بلا تكرار'); return null; }
      q.isTimeline = true;
      q.events = shuffle(ev.map((e, i) => ({ id: i + 1, correctOrder: parseInt(e.correctOrder, 10), text: String(e.text || '').trim() })));   // يُخلط عند الرفع فلا يكشف ترتيب الملف الصواب
      if (q.events.some((e) => !e.text)) { errs.push(where + ': حدث بلا نص'); return null; }
    } else {
      const o = raw.opts || raw.options;
      if (!Array.isArray(o) || o.length < 2 || o.length > 6) { errs.push(where + ': الخيارات من 2 إلى 6'); return null; }
      const a = parseInt(raw.ans != null ? raw.ans : raw.answer, 10);
      if (isNaN(a) || a < 0 || a >= o.length) { errs.push(where + ': رقم الإجابة خارج المدى'); return null; }
      q.opts = o.map((x) => String(x).trim()); q.ans = a;
    }
    Object.keys(q).forEach((k) => q[k] === undefined && delete q[k]);
    return q;
  }
  /* v3.0.19: ترتيب الإصحاحات تلقائيًا (السفر بترتيب ظهوره ثم رقم الإصحاح) وإعادة ترقيم معرّفات الأسئلة */
  function orderChapters(o) {
    const key = (c) => String(c.bookId || c.book || ''), bk = [];
    o.chapters.forEach((c) => { if (bk.indexOf(key(c)) < 0) bk.push(key(c)); });
    o.chapters = o.chapters.map((c, i) => ({ c: c, i: i }))
      .sort((a, b) => (bk.indexOf(key(a.c)) - bk.indexOf(key(b.c))) || ((parseInt(a.c.num, 10) || 0) - (parseInt(b.c.num, 10) || 0)) || (a.i - b.i)).map((x) => x.c);
    o.chapters.forEach((c, i) => (c.qs || []).forEach((q, k) => { q.id = 'c' + (i + 1) + 'q' + (k + 1); }));
    return o;
  }
  function normalize(src) {
    const errs = [], warns = [];
    if (src && src.v === 3) { if (Array.isArray(src.chapters)) orderChapters(src); return { data: src, errs: [], warns: [], sum: summary(src) }; }
    if (!src || !Array.isArray(src.books)) return { data: null, errs: ['الصيغة غير معروفة: المتوقع ملف مسابقة بطرس (books) أو v3'], warns: [], sum: '' };
    const lib = (Sync.books() || []), out = { v: 3, title: String(src.title || ''), timing: { q: DEF_Q, tl: DEF_TL }, chapters: [], final: [] };
    if (src.timing) { const q = parseInt(src.timing.q != null ? src.timing.q : src.timing.mc, 10), t = parseInt(src.timing.tl != null ? src.timing.tl : src.timing.timeline, 10); if (!isNaN(q)) out.timing.q = q; if (!isNaN(t)) out.timing.tl = t; }
    src.books.forEach((b, bi) => {
      const hit = lib.find((x) => x.id === b.bookId || x.title === b.name || x.short_title === b.name);
      if (!hit) warns.push('السفر «' + b.name + '» غير مسجّل في الأسفار: لن يظهر نص القراءة له.');
      (b.chapters || []).forEach((ch) => {
        const ci = out.chapters.length + 1, qs = [];
        (ch.questions || []).forEach((raw, k) => { const q = normQ(raw, 'c' + ci + 'q' + (k + 1), errs, b.name + ' إصحاح ' + ch.num + ' سؤال ' + (k + 1)); if (q) qs.push(q); });
        if (qs.length < PER_CH) warns.push(b.name + ' إصحاح ' + ch.num + ': ' + qs.length + ' سؤالًا فقط (المطلوب ' + PER_CH + ' على الأقل).');
        out.chapters.push({ book: String(b.name), bookId: hit ? hit.id : null, num: parseInt(ch.num, 10), qs: qs });
      });
      (b.finalQuestions || []).forEach((raw, k) => { const q = normQ(raw, 'f' + (out.final.length + 1), errs, b.name + ' شامل ' + (k + 1)); if (q) out.final.push(q); });
    });
    if (!out.chapters.length) errs.push('لا توجد إصحاحات');
    else orderChapters(out);
    if (out.final.length < FINAL_N) warns.push('بنك الامتحان الشامل ' + out.final.length + ' سؤالًا (الأفضل ' + FINAL_N + ' فأكثر بـ10 سهل/10 متوسط/10 صعب).');
    const ids = {}; out.chapters.forEach((c) => c.qs.forEach((q) => { ids[q.id] = 1; })); out.final.forEach((q) => { ids[q.id] = 1; });
    const n = out.chapters.reduce((t, c) => t + c.qs.length, 0) + out.final.length;
    if (Object.keys(ids).length !== n) errs.push('معرّفات الأسئلة غير فريدة');
    if (JSON.stringify(out).length > 190000) errs.push('الملف أكبر من الحد (200 ألف حرف). قلّل الأسئلة.');
    return { data: errs.length ? null : out, errs: errs, warns: warns, sum: summary(out) };
  }
  const summary = (d) => d && d.chapters ? `${ar(d.chapters.length)} إصحاحًا — ${d.chapters.map((c) => ar(c.qs.length)).join('، ')} سؤالًا — الشامل ${ar((d.final || []).length)} سؤالًا` : '';
  /* v3.0.19: مراجعة قبل تأكيد الرفع: مواعيد المسابقة + كل إصحاح بالترتيب (الأسئلة، أسئلة الترتيب، تنبيهات) */
  function reviewHtml(d) {
    const sched = getStore(STORE.schedule, DEFAULT_SCHEDULE) || DEFAULT_SCHEDULE, t = schedTimes(sched);
    const fmt = (x) => (x ? esc(String(x).replace('T', ' ')) : 'غير محدد'), tq = d.timing || {};
    const warn = [], byBook = {};
    d.chapters.forEach((c) => { const k = c.book || ''; (byBook[k] = byBook[k] || []).push(parseInt(c.num, 10)); });
    Object.keys(byBook).forEach((b) => {
      const ns = byBook[b].filter((n) => !isNaN(n)), lo = Math.min.apply(null, ns), hi = Math.max.apply(null, ns), miss = [];
      for (let n = lo; n <= hi; n++) if (ns.indexOf(n) < 0) miss.push(n);
      if (miss.length) warn.push('«' + b + '»: ينقص إصحاح ' + miss.join('، '));
    });
    const rows = d.chapters.map((c, i) => {
      const qs = c.qs || [], tl = qs.filter((q) => q.isTimeline).length, low = qs.length < PER_CH, nb = !c.bookId;
      const notes = [low ? 'أقل من ' + PER_CH : '', nb ? 'السفر غير مسجّل (بلا نص قراءة)' : ''].filter(Boolean).join(' · ');
      return `<div class="q3-rv-row${low || nb ? ' q3-rv-warn' : ''}"><b>${ar(i + 1)}</b><div><strong>${esc(c.book)} — إصحاح ${ar(c.num)}</strong>` +
        `<small>${ar(qs.length)} سؤالًا${tl ? ' · ' + ar(tl) + ' ترتيب' : ''}${notes ? ' · ⚠️ ' + esc(notes) : ''}</small></div></div>`;
    }).join('');
    return `<div class="q3-rv"><div class="q3-rv-h">مراجعة قبل الرفع</div>` +
      `<small class="q3-rv-meta">البداية: ${fmt(t.starts)} · النهاية: ${fmt(t.ends)}<br>الوقت لكل سؤال: ${tq.q > 0 ? ar(tq.q) + ' ث' : 'بلا وقت'} · سؤال الترتيب: ${tq.tl > 0 ? ar(tq.tl) + ' ث' : 'بلا وقت'}</small>` +
      `<div class="q3-rv-note">الترتيب أدناه هو ترتيب الظهور للخادم (السفر ثم رقم الإصحاح). غيّره بإعادة اختيار الملفات.</div>${rows}` +
      `<div class="q3-rv-row"><b>★</b><div><strong>الامتحان الشامل</strong><small>${ar((d.final || []).length)} سؤالًا${(d.final || []).length < FINAL_N ? ' · ⚠️ أقل من ' + FINAL_N : ''}</small></div></div>` +
      (warn.length ? `<div class="sched-note">${warn.map(esc).join('<br>')}</div>` : '') +
      `<button class="btn btn-outline btn-sm" onclick="q3CancelStaged()">إلغاء</button></div>`;
  }
  window.q3CancelStaged = function () {
    staged = null; rawFiles = []; const box = $('owner-contest-preview'); if (box) box.innerHTML = '';
    $('owner-contest-btn') && ($('owner-contest-btn').textContent = 'فحص ورفع الأسئلة');
  };
  window.saveOwnerContestJson = async function () {
    if (!requireRole('owner')) return;
    const box = $('owner-contest-preview');
    if (staged) {
      const data = staged; staged = null;
      const sched = getStore(STORE.schedule, DEFAULT_SCHEDULE) || DEFAULT_SCHEDULE, t = schedTimes(sched), label = sched.book || data.title || '';
      const r = await Sync.call('admin_save_contest', { p_cid: contestIdFor(data, label), p_book_id: sched.bookId || null, p_book_label: label, p_info: sched.info || '',
        p_timer: data.timing.q, p_starts: t.starts, p_ends: t.ends, p_questions: JSON.stringify(data), p_base_cid: null });
      $('owner-contest-btn') && ($('owner-contest-btn').textContent = 'فحص ورفع الأسئلة');
      if (!r.ok) return showToast(r.error, 'error');
      if (box) box.innerHTML = '';
      resetQuizState(); showToast('تم رفع المسابقة'); adminAfterSave(); return;
    }
    let parsed; const raw = $('owner-contest-json').value;
    try { parsed = JSON.parse(raw); } catch (e) {
      const je = jsonErr(raw, e), ta = $('owner-contest-json');
      if (box) box.innerHTML = `<div class="sched-note" style="border-color:var(--danger)"><strong>أخطاء (لن يُرفع):</strong><br>${esc(je.msg)}<br>عدّل النص في المربع أعلاه ثم اضغط «فحص ورفع الأسئلة».</div>`;
      if (ta && je.pos >= 0) { ta.focus(); try { ta.setSelectionRange(je.pos, Math.min(raw.length, je.pos + 1)); } catch (x) { /* */ } ta.scrollTop = Math.max(0, (je.line - 3)) * 18; }
      return showToast('خطأ في صيغة JSON', 'error');
    }
    const n = normalize(parsed);
    if (box) box.innerHTML = (n.errs.length ? `<div class="sched-note" style="border-color:var(--danger)"><strong>أخطاء (لن يُرفع):</strong><br>${n.errs.slice(0, 12).map(esc).join('<br>')}<br><small>عدّل النص في المربع أعلاه ثم اضغط «فحص ورفع الأسئلة».</small></div>` : '') +
      (n.warns.length ? `<div class="sched-note"><strong>تنبيهات:</strong><br>${n.warns.slice(0, 12).map(esc).join('<br>')}</div>` : '') + (n.data ? reviewHtml(n.data) : (n.sum ? `<p class="json-hint">${esc(n.sum)}</p>` : ''));
    if (!n.data) return;
    staged = n.data;
    $('owner-contest-btn') && ($('owner-contest-btn').textContent = 'تأكيد الرفع (سيستبدل المسابقة الحالية)');
  };

  /* v3.0.3: رفع أكثر من ملف JSON للسفر الواحد ودمجها في مسابقة واحدة قبل الفحص */
  function mergeFiles(list) {
    const errs = [], kind = (j) => (j && j.v === 3 && Array.isArray(j.chapters)) ? 'v3' : (j && Array.isArray(j.books) ? 'peter' : 'bad');
    list.forEach((x) => { if (kind(x.json) === 'bad') errs.push('الملف «' + x.name + '»: صيغة غير معروفة (المتوقع ملف مسابقة بطرس أو v3)'); });
    if (errs.length) return { errs: errs };
    const kinds = list.map((x) => kind(x.json));
    if (kinds.some((k) => k !== kinds[0])) return { errs: ['لا يمكن دمج ملفات بصيغ مختلفة (بطرس مع v3). ارفع كل صيغة على حدة.'] };
    const title = (list.find((x) => x.json.title) || { json: {} }).json.title || '', timing = (list.find((x) => x.json.timing) || { json: {} }).json.timing;
    const seen = {}, dup = (key, name) => { if (seen[key]) { errs.push('الإصحاح مكرر بين الملفات: ' + name); return true; } seen[key] = 1; return false; };
    let out;
    if (kinds[0] === 'peter') {
      out = { title: title, books: [] }; if (timing) out.timing = timing;
      list.forEach((x) => x.json.books.forEach((b) => {
        const key = b.bookId || b.name; let t = out.books.find((y) => (y.bookId || y.name) === key);
        if (!t) { t = Object.assign({}, b, { chapters: [], finalQuestions: [] }); out.books.push(t); }
        (b.chapters || []).forEach((ch) => { if (!dup('p|' + key + '|' + parseInt(ch.num, 10), (b.name || key) + ' إصحاح ' + ch.num)) t.chapters.push(ch); });
        (b.finalQuestions || []).forEach((fq) => t.finalQuestions.push(fq));
      }));
    } else {
      out = { v: 3, title: title, timing: timing || { q: DEF_Q, tl: DEF_TL }, chapters: [], final: [] };
      list.forEach((x) => {
        x.json.chapters.forEach((ch) => { if (!dup('v|' + (ch.bookId || ch.book) + '|' + ch.num, (ch.book || '') + ' إصحاح ' + ch.num)) out.chapters.push(ch); });
        (x.json.final || []).forEach((fq) => out.final.push(fq));
      });
      out.chapters.forEach((c, i) => { (c.qs || []).forEach((q, k) => { q.id = 'c' + (i + 1) + 'q' + (k + 1); }); });
      out.final.forEach((q, i) => { q.id = 'f' + (i + 1); });
    }
    return errs.length ? { errs: errs } : { data: out, errs: [] };
  }
  /* v3.0.20: عند أي خطأ في الملفات (صيغة JSON، حجم، دمج/تكرار) تُحفظ الملفات في محرّر قابل للتعديل بدل رميها */
  let rawFiles = [];
  function jsonErr(text, e) {
    const msg = String((e && e.message) || ''); let pos = -1, m;
    if ((m = /position (\d+)/.exec(msg))) pos = parseInt(m[1], 10);
    else if ((m = /line (\d+) column (\d+)/.exec(msg))) { const L = text.split('\n'); pos = 0; for (let i = 0; i < parseInt(m[1], 10) - 1 && i < L.length; i++) pos += L[i].length + 1; pos += Math.max(0, parseInt(m[2], 10) - 1); }
    if (pos < 0 || pos > text.length) return { msg: 'خطأ في صيغة JSON', pos: -1, line: 0 };
    const before = text.slice(0, pos).split('\n'), line = before.length, col = before[before.length - 1].length + 1;
    return { msg: 'خطأ في صيغة JSON — السطر ' + ar(line) + ' العمود ' + ar(col), pos: pos, line: line };
  }
  function syncRaw() { rawFiles.forEach((f, i) => { const t = $('q3-rf-' + i); if (t) f.text = t.value; }); }
  function renderFileEditor(errs) {
    const box = $('owner-contest-preview'); if (!box) return;
    const files = rawFiles.map((f, i) => {
      const bad = !!f.err;
      return `<details class="q3-fe"${bad ? ' open' : ''}><summary>${bad ? '❌' : '✅'} ${esc(f.name)}${bad ? ' — ' + esc(f.err.msg) : ''}</summary>` +
        (f.big ? '' : `<textarea id="q3-rf-${i}" class="form-control" style="font-family:monospace;direction:ltr;text-align:left;min-height:170px;margin-top:6px;">${esc(f.text)}</textarea>`) +
        `<div class="q3-fe-btns">${bad && f.err.pos >= 0 ? `<button class="btn btn-outline btn-sm" onclick="q3FileErrPos(${i})">📍 موضع الخطأ</button>` : ''}<button class="btn btn-outline btn-sm" onclick="q3DropFile(${i})">🗑️ إزالة الملف</button></div></details>`;
    }).join('');
    box.innerHTML = `<div class="sched-note" style="border-color:var(--danger)"><strong>أخطاء (لن يُرفع):</strong><br>${errs.slice(0, 12).map(esc).join('<br>')}</div>` +
      `<div class="q3-rv"><div class="q3-rv-h">تعديل الملفات</div><div class="q3-rv-note">عدّل النص في المربع ثم «إعادة الفحص». الملفات السليمة تبقى هنا ولا يُرفع شيء قبل نجاح الفحص.</div>${files}` +
      `<button class="btn btn-gold btn-sm" onclick="q3RecheckFiles()">🔄 تطبيق التعديل وإعادة الفحص</button> <button class="btn btn-outline btn-sm" onclick="q3CancelStaged()">إلغاء</button></div>`;
  }
  function processFiles() {
    const box = $('owner-contest-preview'), list = [], errs = [];
    staged = null; $('owner-contest-btn') && ($('owner-contest-btn').textContent = 'فحص ورفع الأسئلة');
    rawFiles.forEach((f) => {
      f.err = null;
      if (f.big) { f.err = { msg: 'أكبر من الحد (1.5 ميجا)', pos: -1 }; errs.push('الملف «' + f.name + '» أكبر من الحد (1.5 ميجا)'); return; }
      try { list.push({ name: f.name, json: JSON.parse(f.text) }); } catch (e) { f.err = jsonErr(f.text, e); errs.push('الملف «' + f.name + '»: ' + f.err.msg); }
    });
    let m = null;
    if (!errs.length) { m = mergeFiles(list); if (!m.data) m.errs.forEach((x) => errs.push(x)); }
    if (errs.length) return renderFileEditor(errs);
    if (box) box.innerHTML = '';
    $('owner-contest-json').value = JSON.stringify(m.data, null, 1);
    showToast('تم دمج ' + ar(list.length) + ' ملف');
    window.saveOwnerContestJson();
  }
  window.q3RecheckFiles = function () { if (!requireRole('owner')) return; syncRaw(); processFiles(); };
  window.q3DropFile = function (i) { syncRaw(); rawFiles.splice(i, 1); if (!rawFiles.length) return window.q3CancelStaged(); processFiles(); };
  window.q3FileErrPos = function (i) {
    const f = rawFiles[i], t = $('q3-rf-' + i); if (!f || !f.err || !t) return;
    t.focus(); try { t.setSelectionRange(f.err.pos, Math.min(t.value.length, f.err.pos + 1)); } catch (e) { /* */ }
    t.scrollTop = Math.max(0, (f.err.line - 3)) * 18;
  };
  window.ownerContestFilesPicked = async function (inp) {
    if (!requireRole('owner')) { inp.value = ''; return; }
    const files = Array.from(inp.files || []);
    inp.value = '';
    if (!files.length) return;
    rawFiles = [];
    for (const f of files) {
      if (f.size > 1500000) rawFiles.push({ name: f.name, text: '', big: true });
      else { try { rawFiles.push({ name: f.name, text: await f.text() }); } catch (e) { rawFiles.push({ name: f.name, text: '', big: true }); } }
    }
    processFiles();
  };

  window.Quiz3Tools = { normalize: normalize, orderChapters: orderChapters, reviewHtml: reviewHtml, mergeFiles: mergeFiles, pickChapter: pickChapter, pickFinal: pickFinal };   // للاختبار اليدوي من الـconsole

  /* ---------- تشغيل ---------- */
  document.addEventListener('DOMContentLoaded', () => { setTimeout(recoverActive, 1500); });
  if (document.readyState !== 'loading') setTimeout(recoverActive, 1500);
})();
