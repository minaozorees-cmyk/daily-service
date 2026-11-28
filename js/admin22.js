'use strict';
/* v3.0.26 — توليد الخطة اليومية (مالك فقط).
   يقرأ الأيام (plan_ai_targets) → يولّد عبر Edge Function → معاينة → اعتماد بـ admin_save_plan. */
(function () {
  const FN = 'smooth-function';   // اسم الـEdge Function في Supabase (v3.0.27)
  const MAX_DAYS = 30;
  const DRAFT = 'ds_v3_planai_draft';
  const ERR = {
    FORBIDDEN: 'هذه الميزة للمالك فقط.', QUOTA: 'تجاوزت الحد اليومي للتوليد. حاول غدًا.',
    NO_KEY: 'مفتاح الخدمة غير مضبوط في الـSecrets.', BAD_INPUT: 'بيانات غير صالحة.',
    SERVER: 'تعذّر التوليد الآن. حاول مرة أخرى.'
  };
  let busy = false;

  const $$ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const key = () => DRAFT + ':' + (((window.Auth && Auth.getUser()) || {}).id || '');
  const loadDraft = () => { try { return JSON.parse(localStorage.getItem(key()) || 'null'); } catch (e) { return null; } };
  const saveDraft = (d) => { try { localStorage.setItem(key(), JSON.stringify(d)); } catch (e) { /* */ } };
  const clearDraft = () => { try { localStorage.removeItem(key()); } catch (e) { /* */ } };
  const info = (t) => { const e = $$('planai-info'); if (e) e.textContent = t || ''; };
  const owner = () => { const u = Auth.getUser(); if (!u || u.role !== 'owner') { showToast('غير مصرح لك بهذا الإجراء', 'error'); return false; } return true; };

  async function agpeyaHours() {
    try {
      const b = await Books.load('agpeya');
      return b.sections.map((s) => {
        const c = b.chapters[String(s.n)] || {};
        return { n: s.n, title: s.title, blocks: (c.blocks || []).map((x) => x.title) };
      });
    } catch (e) { return []; }
  }

  async function chapterText(t) {
    try {
      const b = await Books.load(t.book_id), c = b.chapters[String(t.section)];
      if (!c) return '';
      const out = [];
      for (let i = 0; i < c.nums.length; i++) {
        const n = c.nums[i];
        if (t.verse_from && n < t.verse_from) continue;
        if (t.verse_to && n > t.verse_to) continue;
        out.push(n + ' ' + c.verses[i]);
      }
      return out.join(' ').slice(0, 5000);
    } catch (e) { return ''; }
  }

  function prayerText(r, hours) {
    const h = hours.find((x) => x.n === r.hour);
    if (!h) return '';
    const blk = typeof r.block === 'number' && h.blocks[r.block] ? ' — ' + h.blocks[r.block] : '';
    return ('الأجبية: ' + h.title + blk + (r.note ? '. ' + r.note : '')).slice(0, 500);
  }

  async function targets(skipComplete) {
    const from = $$('planai-start').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) { showToast('اختر تاريخ البداية', 'error'); return null; }
    const r = await Sync.call('plan_ai_targets', { p_from: from, p_max: MAX_DAYS });
    if (!r.ok) { showToast(r.error, 'error'); return null; }
    let list = Array.isArray(r.data) ? r.data : [];
    const withReading = list.length;
    if (skipComplete) list = list.filter((x) => !(x.has_med && x.has_prayer && x.has_chal));
    info(withReading + ' يوم فيها قراءة · سيُولَّد لـ ' + list.length + ' يوم');
    return list;
  }

  async function generate(list, draft) {
    const hours = draft.hours && draft.hours.length ? draft.hours : await agpeyaHours();
    draft.hours = hours;
    const items = [];
    for (let i = 0; i < list.length; i++) {
      info('تجهيز النصوص… ' + (i + 1) + ' / ' + list.length);
      const t = list[i];
      items.push({ day: t.day, book: t.book_title, section: t.section, vfrom: t.verse_from, vto: t.verse_to, text: await chapterText(t) });
    }
    info('جارٍ التوليد… قد يستغرق دقيقة أو أكثر.');
    const r = await Auth.fn(FN, { items: items, agpeya: hours }, 170000);
    if (!r.ok) {
      const code = r.data && r.data.error;
      if (r.data && r.data.detail) info('تفاصيل: ' + r.data.detail);
      showToast(r.offline ? 'انقطع الاتصال أو انتهت المهلة. أعد المحاولة (زر استكمال).' : (ERR[code] || ERR.SERVER), 'error');
      return false;
    }
    const res = (r.data && r.data.results) || [];
    if (r.data && r.data.detail) info('⚠️ تعذّر بعض الأيام — ' + r.data.detail);
    list.forEach((t) => {
      let d = draft.days.find((x) => x.day === t.day);
      if (!d) { d = { day: t.day, book_id: t.book_id, book_title: t.book_title, section: t.section, verse_from: t.verse_from, verse_to: t.verse_to, meditation: '', prayer: '', challenge: '', include: true }; draft.days.push(d); }
      const g = res.find((x) => x.day === t.day);
      if (g) { d.meditation = g.meditation; d.challenge = g.challenge; d.prayer = prayerText(g, hours); d.failed = false; }
      else d.failed = true;
    });
    draft.days.sort((a, b) => (a.day < b.day ? -1 : 1));
    saveDraft(draft);
    return true;
  }

  const missing = (d) => !d.meditation || !d.challenge || !d.prayer || d.failed;

  function render() {
    const draft = loadDraft(), box = $$('planai-preview'), rb = $$('planai-resume');
    if (!box) return;
    if (!draft || !draft.days.length) { box.innerHTML = ''; if (rb) rb.style.display = 'none'; return; }
    const miss = draft.days.filter(missing).length;
    if (rb) rb.style.display = miss ? '' : 'none';
    box.innerHTML = '<div class="json-hint">⚠️ مولّد بالذكاء الاصطناعي — راجع كل يوم قبل الاعتماد.' + (miss ? ' · ناقص: ' + miss + ' يوم' : '') + '</div>' +
      draft.days.map((d) => `
      <div class="json-box" style="margin-top:8px;">
        <label class="bulk-check"><input type="checkbox" ${d.include ? 'checked' : ''} onchange="planAiToggle('${d.day}', this.checked)" />
          <b>${esc(d.day)}</b> — ${esc(d.book_title)} ${esc(d.section)} ${missing(d) ? '⚠️ ناقص' : ''}</label>
        <textarea class="form-control" rows="4" placeholder="التأمل" onchange="planAiEdit('${d.day}','meditation',this.value)">${esc(d.meditation)}</textarea>
        <input class="form-control" placeholder="الصلاة (الأجبية)" value="${esc(d.prayer)}" onchange="planAiEdit('${d.day}','prayer',this.value)" />
        <textarea class="form-control" rows="2" placeholder="تحدي الخدمة" onchange="planAiEdit('${d.day}','challenge',this.value)">${esc(d.challenge)}</textarea>
      </div>`).join('') +
      '<div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">' +
      '<button class="btn btn-primary" onclick="planAiApprove()">✅ اعتماد وحفظ</button>' +
      '<button class="btn btn-outline" onclick="planAiDiscard()">🗑️ تجاهل المسودة</button></div>';
  }

  window.planAiToggle = (day, v) => { const d = loadDraft(); if (!d) return; const x = d.days.find((y) => y.day === day); if (x) { x.include = !!v; saveDraft(d); } };
  window.planAiEdit = (day, f, v) => {
    const lim = { meditation: 6000, prayer: 500, challenge: 1500 }[f];
    const d = loadDraft(); if (!d) return; const x = d.days.find((y) => y.day === day);
    if (x) { x[f] = String(v).slice(0, lim); saveDraft(d); }
  };
  window.planAiDiscard = () => { if (confirm('حذف المسودة؟')) { clearDraft(); info(''); render(); } };

  async function run(list, draft) {
    if (busy) return; busy = true;
    const b = $$('planai-btn'); if (b) b.disabled = true;
    try { await generate(list, draft); }
    finally { busy = false; if (b) b.disabled = false; render(); }
  }

  window.planAiStart = async () => {
    if (!owner() || busy) return;
    const list = await targets($$('planai-skip').checked);
    if (!list) return;
    if (!list.length) return showToast('لا توجد أيام تحتاج توليدًا من هذا التاريخ', 'error');
    if (!confirm('توليد تأمل وصلاة وتحدي لـ ' + list.length + ' يوم؟')) return;
    await run(list, { from: $$('planai-start').value, hours: [], days: [] });
  };

  window.planAiResume = async () => {
    if (!owner() || busy) return;
    const draft = loadDraft();
    if (draft) {
      const todo = draft.days.filter(missing).map((d) => ({ day: d.day, book_id: d.book_id, book_title: d.book_title, section: d.section, verse_from: d.verse_from, verse_to: d.verse_to }));
      if (!todo.length) return showToast('لا يوجد ناقص في المسودة');
      return run(todo, draft);
    }
    const list = await targets(true);           // لا مسودة: نكمّل الناقص في الخطة المحفوظة
    if (!list || !list.length) return showToast('لا يوجد ناقص');
    await run(list, { from: $$('planai-start').value, hours: [], days: [] });
  };

  window.planAiApprove = async () => {
    if (!owner() || busy) return;
    const draft = loadDraft(); if (!draft) return;
    const sel = draft.days.filter((d) => d.include);
    if (!sel.length) return showToast('لم تختر أي يوم', 'error');
    if (!confirm('حفظ ' + sel.length + ' يوم في الخطة؟')) return;
    const over = $$('planai-over').checked;
    busy = true; let saved = 0; const failed = [];
    try {
      for (let i = 0; i < sel.length; i++) {
        const d = sel[i]; info('جارٍ الحفظ… ' + (i + 1) + ' / ' + sel.length);
        const g = await Sync.call('plan_get', { p_day: d.day });
        if (!g.ok) { failed.push(d.day); continue; }
        const p = (g.data && g.data.plan) || {};
        const pick = (cur, gen) => (cur && String(cur).trim() && !over) ? cur : gen;
        const r = await Sync.call('admin_save_plan', {
          p_day: d.day, p_book_id: p.book_id || d.book_id, p_section: p.section || d.section,
          p_verse_from: p.verse_from == null ? d.verse_from : p.verse_from,
          p_verse_to: p.verse_to == null ? d.verse_to : p.verse_to,
          p_meditation: pick(p.meditation, d.meditation), p_prayer: pick(p.prayer, d.prayer), p_challenge: pick(p.challenge, d.challenge)
        });
        if (r.ok) saved++; else failed.push(d.day);
      }
    } finally { busy = false; }
    try { adminPlanLoadedFor = null; adminLoadPlanDay(); adminAfterSave(); } catch (e) { /* */ }
    if (!failed.length) { clearDraft(); info(''); showToast('تم حفظ ' + saved + ' يوم'); }
    else {
      const dd = loadDraft(); dd.days.forEach((x) => { if (failed.indexOf(x.day) >= 0) x.failed = true; else x.include = false; });
      saveDraft(dd); showToast('تم حفظ ' + saved + ' · تعذّر ' + failed.length + ' (راجع التواريخ)', 'warning');
    }
    render();
  };

  /* ---------- إعدادات الذكاء الاصطناعي (مفتاح/مزوّد/نموذج) ---------- */
  const cmsg = (t) => { const e = $$('planai-cfg-msg'); if (e) e.textContent = t || ''; };
  function cfgShow(c) {
    const st = $$('planai-cfg-status'); if (!st || !c) return;
    st.textContent = (c.has_key ? '✅ مفتاح محفوظ (…' + c.key_tail + ')' : '⚠️ لا يوجد مفتاح محفوظ (يُستعمل Secret إن وُجد)') +
      ' · المزوّد: ' + (c.provider || 'تلقائي') + ' · النموذج: ' + (c.model || 'الافتراضي');
    $$('planai-cfg-prov').value = c.provider || ''; $$('planai-cfg-model').value = c.model || '';
  }
  window.planAiCfgLoad = async () => {
    if (!owner()) return;
    const r = await Sync.call('owner_ai_settings_get', {});
    if (!r.ok) { cmsg(r.error); return; }
    cfgShow(r.data);
  };
  async function cfgSave(keyArg) {
    const r = await Sync.call('owner_ai_settings_set', { p_provider: $$('planai-cfg-prov').value, p_model: $$('planai-cfg-model').value.trim(), p_key: keyArg });
    if (!r.ok) { cmsg(r.error); showToast(r.error, 'error'); return false; }
    $$('planai-cfg-key').value = ''; cfgShow(r.data); return true;
  }
  window.planAiCfgSave = async () => {
    if (!owner()) return;
    const k = $$('planai-cfg-key').value.trim();
    if (await cfgSave(k ? k : null)) { cmsg('تم الحفظ.'); showToast('تم حفظ الإعدادات'); }
  };
  window.planAiCfgDelKey = async () => {
    if (!owner() || !confirm('حذف المفتاح المحفوظ؟')) return;
    if (await cfgSave('')) { cmsg('حُذف المفتاح.'); showToast('حُذف المفتاح'); }
  };
  window.planAiCfgTest = async () => {
    if (!owner()) return;
    cmsg('جارٍ الاختبار…');
    const r = await Auth.fn(FN, { test: true }, 60000);
    const d = r.data || {};
    if (r.ok && d.ok) cmsg('✅ الاتصال يعمل (' + d.provider + ' · ' + d.model + ')');
    else if (d.error === 'NO_KEY') cmsg('⚠️ لا يوجد مفتاح. أدخله واحفظ أولًا.');
    else if (d.detail) cmsg('❌ ' + d.provider + ' · ' + d.model + ' — ' + d.detail);
    else cmsg('❌ ' + (r.offline ? 'انقطع الاتصال أو انتهت المهلة.' : (ERR[d.error] || ERR.SERVER)));
  };

  document.addEventListener('DOMContentLoaded', () => { const s = $$('planai-start'); if (s && !s.value && window.todayIso) s.value = todayIso(); render(); });
})();
