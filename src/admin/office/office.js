// The living part of the office: refreshes the scene, opens the sheets and sends decisions. Every decision
// goes to the same routes as the approvals page; nothing is approved without a press on a labelled button.
import { scene, handsLine, postSheet, agentSheet, waitSheet, daySheet, slides, storySheet, approveLabel } from './office-scene.js';

const $ = (s, root = document) => root.querySelector(s);
const root = $('#of-scene'); const dlg = $('#of-dlg'); const box = $('#of-box'); const toast = $('#of-toast');
let data = JSON.parse($('#of-data').textContent);
let loadedAt = performance.now();
let drawn = scene(data);
let open = null; // what the sheet shows: { kind, data, i?, opener? }. Its data stays as it was when opened.
let busy = false;
let pressed = ''; // the thing in the scene that was pressed last; focus goes back to it when its sheet closes
const edits = new Map(); // text and time typed into a post, kept while the page is open
const nowLocal = () => new Date(data.clock + performance.now() - loadedAt).toISOString().slice(0, 16);
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || root.classList.contains('of-still');

// ---------- Scene
const sel = (b) => (b?.dataset?.a ? `[data-a="${b.dataset.a}"][data-v="${CSS.escape(b.dataset.v || '')}"]` : '');
function draw() {
  const html = scene(data);
  if (html === drawn) return;
  const keep = root.contains(document.activeElement) ? sel(document.activeElement) : '';
  drawn = html; root.innerHTML = html; $('#of-sub').textContent = handsLine(data);
  if (keep) $(keep, root)?.focus({ preventScroll: true });
}
async function call(url, body) {
  const res = await fetch(url, body ? { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() } : { headers: { Accept: 'application/json' } });
  if (!(res.headers.get('content-type') || '').includes('json')) throw Object.assign(new Error(res.status === 403 ? 'Энэ үйлдлийг зөвхөн эзэмшигч хийнэ.' : res.ok ? 'Нэвтрэлтийн хугацаа дууссан байна.' : 'Сервер хариу өгсөнгүй. Дахин оролдоно уу.'), { login: res.ok });
  const out = await res.json();
  if (out.ok === false) throw new Error(out.message || 'Болсонгүй.');
  return out;
}
async function refresh() {
  const next = await call('/admin/office/data');
  const more = next.pending - data.pending;
  data = next; loadedAt = performance.now(); draw();
  if (more > 0 && !open) say(`Шинэ пост ирлээ. Нийт ${next.pending} пост хүлээж байна.`);
}
let lost = false;
setInterval(() => {
  if (document.hidden || busy || lost) return;
  refresh().catch((e) => { if (e.login) { lost = true; say(e.message, { href: `/admin/login?next=${encodeURIComponent('/admin/office')}`, text: 'Нэвтрэх' }); } });
}, 15_000);

// ---------- Messages
let sayTimer;
function say(text, act) {
  toast.replaceChildren(Object.assign(document.createElement('span'), { textContent: text }));
  if (act) {
    const b = document.createElement(act.href ? 'a' : 'button');
    b.textContent = act.text;
    if (act.href) b.href = act.href; else b.onclick = () => { toast.replaceChildren(); act.run(); };
    toast.append(b);
  }
  clearTimeout(sayTimer);
  if (!act?.href) sayTimer = setTimeout(() => toast.replaceChildren(), 9000);
}
function fail(e) {
  $('.of-err', box)?.remove();
  const p = Object.assign(document.createElement('p'), { className: 'of-err', textContent: e.message });
  p.setAttribute('role', 'alert');
  if (e.login) p.append(' ', Object.assign(document.createElement('a'), { href: `/admin/login?next=${encodeURIComponent('/admin/office')}`, textContent: 'Нэвтрэх' }));
  box.append(p);
}

// ---------- Sheets
function show(kind, html, more = {}) {
  if (!html) return;
  const first = !dlg.open;
  open = { kind, data: open?.data || data, opener: open?.opener || pressed, ...more };
  box.innerHTML = html;
  dlg.className = `of-dlg${kind === 'story' ? ' of-dark' : kind === 'post' ? '' : ' of-small'}`;
  if (first) dlg.showModal();
  const h = $('#of-h', box); if (h) { h.tabIndex = -1; h.style.outline = 'none'; h.focus({ preventScroll: true }); }
  $('.of-body', box)?.scrollTo(0, 0);
}
function showPost(i) {
  const d = open?.data || data;
  if (!d.posts[i]) return;
  const posts = d.posts.map((p) => ({ ...p, ...edits.get(p.id) }));
  show('post', postSheet({ ...d, posts }, i, nowLocal()), { i, id: d.posts[i].id });
}
// The browser reports a closed sheet a moment later; by then another one may be open, so cleaning up happens here.
function shut() {
  if (dlg.open) dlg.close();
  const back = open?.opener; open = null; box.replaceChildren();
  if (back) $(back, root)?.focus({ preventScroll: true });
}
dlg.addEventListener('close', () => { if (!dlg.open && open) shut(); }); // the Esc key and the phone's back gesture
dlg.addEventListener('click', (e) => { if (e.target === dlg) shut(); });

const panel = (id) => { for (const k of ['of-act', 'of-why', 'of-now']) { const n = $(`#${k}`, box); if (n) n.hidden = k !== id; } $(`#${id} button, #${id} input`, box)?.focus(); };
function label() {
  const L = approveLabel($('#of-at', box).value, nowLocal()); const b = $('#of-ok', box);
  b.textContent = L.text; b.disabled = !L.ok; $('#of-hint', box).textContent = L.hint || '';
  return L;
}
box.addEventListener('input', (e) => {
  if (open?.kind !== 'post' || !['of-cap', 'of-at'].includes(e.target.id)) return;
  edits.set(open.id, { caption: $('#of-cap', box).value, at: $('#of-at', box).value });
  if (e.target.id === 'of-at') { label(); if (!$('#of-now', box).hidden) panel('of-act'); }
});
// Enter in the reason or time field decides nothing.
box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.preventDefault(); });

// The approved poster moves from the sheet to its day on the wall.
async function fly(img, date) {
  const slot = $(`[data-day="${CSS.escape(date)}"]`, root);
  if (!img || !slot) return;
  slot.scrollIntoView({ block: 'center' });
  if (still()) return;
  const to = slot.getBoundingClientRect(); const w = Math.min(img.w, 220); const h = w * 1.25;
  const f = Object.assign(new Image(), { src: img.src, className: 'of-fly', alt: '' });
  Object.assign(f.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, transformOrigin: '0 0' });
  document.body.append(f);
  const x = img.x - to.left; const y = img.y - to.top; const k = w / to.width; const ky = h / to.height;
  await f.animate([{ transform: `translate(${x}px,${y}px) scale(${k},${ky})` }, { transform: `translate(${x / 2}px,${Math.min(y, 0) / 2 + 40}px) scale(${(k + 1) / 2},${(ky + 1) / 2}) rotate(-7deg)`, offset: 0.5 }, { transform: 'none' }], { duration: 650, easing: 'ease-in-out' }).finished.catch(() => {});
  f.remove();
}

async function decide(body, done) {
  if (busy) return;
  busy = true;
  const id = open.id; const pic = $('.of-media img', box); const r = pic?.getBoundingClientRect();
  const img = pic && { src: pic.src, x: r.x, y: r.y, w: r.width };
  const buttons = [...box.querySelectorAll('button')].filter((b) => !b.disabled);
  for (const b of buttons) b.disabled = true;
  try {
    const out = await call(`/admin/approvals/${id}`, body);
    edits.delete(id);
    shut();
    await refresh().catch(() => {});
    if (done) await fly(img, done);
    say(out.message, data.posts.length ? { text: 'Дараагийн пост', run: () => showPost(0) } : undefined);
  } catch (e) {
    for (const b of buttons) b.disabled = false;
    fail(e);
    refresh().catch(() => {});
  } finally { busy = false; }
}
const approve = () => {
  const at = $('#of-at', box).value;
  return decide({ decision: 'approve', caption: $('#of-cap', box).value, schedule_at: at }, (at || nowLocal()).slice(0, 10));
};

const ACT = {
  agent(b) { const k = b.dataset.v; if (k === 'manager' && data.posts.length) showPost(0); else show('agent', agentSheet(data, k)); },
  wait(b) { show('wait', waitSheet(data, b.dataset.v)); },
  day(b) { show('day', daySheet(data, b.dataset.v)); },
  post(b) { showPost(Number(b.dataset.v)); },
  story(b) {
    const list = slides(open?.data || data); const i = Number(b.dataset.v);
    if (i < 0 || i >= list.length) shut(); else show('story', storySheet(list, i));
  },
  close() { shut(); },
  ok() { const L = label(); if (!L.ok) return; if (L.now) panel('of-now'); else approve(); },
  now: approve,
  no() { panel('of-why'); },
  nono() { panel('of-act'); },
  why(b) { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); },
  reject() {
    const note = [...[...box.querySelectorAll('[data-a="why"][aria-pressed="true"]')].map((x) => x.textContent), $('#of-note', box).value.trim()].filter(Boolean).join('. ');
    decide({ decision: 'reject', note });
  },
  async sug(b) {
    if (busy) return;
    busy = true; b.disabled = true;
    const key = b.closest('[data-agent]')?.dataset.agent;
    try {
      const out = await call(`/admin/office/suggestions/${b.dataset.v}`, { status: b.dataset.s });
      await refresh().catch(() => {});
      const opener = open?.opener; open = { data, opener };
      show('agent', agentSheet(data, key));
      say(out.message);
    } catch (e) { b.disabled = false; fail(e); } finally { busy = false; }
  },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('#of-scene [data-a],#of-dlg [data-a]');
  if (b && !b.disabled) { toast.replaceChildren(); if (root.contains(b)) pressed = sel(b); ACT[b.dataset.a]?.(b); }
});

// ---------- Movement switch, remembered on this device
const stop = $('#of-still');
const setStill = (on) => { root.classList.toggle('of-still', on); stop.setAttribute('aria-pressed', String(on)); stop.textContent = on ? 'Хөдөлгөөн асаах' : 'Хөдөлгөөн зогсоох'; };
let saved = false; try { saved = localStorage.getItem('of-still') === '1'; } catch { /* private window */ }
setStill(saved);
stop.onclick = () => { const on = !root.classList.contains('of-still'); setStill(on); try { localStorage.setItem('of-still', on ? '1' : '0'); } catch { /* private window */ } };
