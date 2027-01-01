// The living part of the office: refreshes the scene, opens the sheets and sends decisions. Every decision
// goes to the same routes as the approvals page; nothing is approved without a press on a labelled button.
import { scene, walker, handsLine, postSheet, agentSheet, chatList, waitSheet, daySheet, slides, storySheet, approveLabel, boostSheet } from './office-scene.js';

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
  if (walking) { redraw = true; return; } // after the walk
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
  if (open?.kind === 'boosts' && !busy && !$('[data-p]:not([data-p="main"]):not([hidden])', box)) paintBoosts();
  if (chatOpen() && data.agents.find((a) => a.key === open.key)?.unread) loadChat().catch(() => {});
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

// ---------- Chat with an agent. Words typed but not sent stay while the page is open.
const unsent = new Map(); const chats = new Map(); const sending = new Map();
const chatOpen = () => open?.kind === 'agent' && open.tab === 'chat';
function showAgent(key, tab) {
  const a = data.agents.find((x) => x.key === key);
  if (!a) return;
  const t = tab || (data.chat && (a.unread || !(a.needs || a.idea)) ? 'chat' : 'work');
  open = { opener: open?.opener, data };
  show('agent', agentSheet(data, key, t), { key, tab: t });
  if (t !== 'chat') return;
  $('#of-text', box).value = unsent.get(key) || ''; grow();
  if (chats.has(key) || sending.has(key)) paintChat();
  loadChat().catch(fail);
  if (matchMedia('(pointer: fine)').matches) $('#of-text', box).focus({ preventScroll: true });
}
function grow() { const x = $('#of-text', box); if (x) { x.style.height = 'auto'; x.style.height = `${Math.min(160, x.scrollHeight + 2)}px`; } }
function paintChat() {
  if (!chatOpen()) return;
  const n = $('#of-chat', box); const html = chatList(data, open.key, chats.get(open.key) || { messages: [], tasks: [] }, sending.get(open.key));
  if (n.dataset.html === html) return;
  n.dataset.html = html; n.innerHTML = html; n.scrollTop = n.scrollHeight;
  $('#of-say button', box).disabled = sending.has(open.key);
}
async function loadChat() {
  const key = open.key; const c = await call(`/admin/office/${key}/chat`);
  const before = chats.get(key)?.messages.at(-1)?.id; chats.set(key, c);
  const a = data.agents.find((x) => x.key === key); if (a?.unread) { a.unread = 0; draw(); }
  // A finished reel or poster: its picture and the approve button come with the office's own data.
  if (before && c.messages.at(-1)?.draft_id && c.messages.at(-1).id !== before) await refresh().catch(() => {});
  if (open?.key === key) paintChat();
}
setInterval(() => { if (chatOpen() && !document.hidden && !sending.has(open.key) && chats.get(open.key)?.tasks.some((t) => t.kind !== 'note')) loadChat().catch(() => {}); }, 5000);
async function sendChat(text) {
  const key = open.key; const words = text.trim();
  if (!words || sending.has(key)) return;
  $('.of-err', box)?.remove();
  sending.set(key, words); unsent.delete(key); $('#of-text', box).value = ''; grow(); paintChat();
  try {
    chats.set(key, await call(`/admin/office/${key}/chat`, { text: words }));
    refresh().catch(() => {});
  } catch (e) {
    unsent.set(key, words);
    if (chatOpen() && open.key === key) { const x = $('#of-text', box); if (!x.value) x.value = words; grow(); fail(e); } else say(e.message);
  } finally { sending.delete(key); paintChat(); if (chatOpen() && open.key === key) { const n = $('#of-chat', box); n.scrollTop = n.scrollHeight; $('#of-say button', box).disabled = false; } }
}
box.addEventListener('submit', (e) => { if (e.target.id === 'of-say') { e.preventDefault(); sendChat($('#of-text', box).value); } });
box.addEventListener('input', (e) => { if (e.target.id === 'of-text') { unsent.set(open.key, e.target.value); grow(); } });
// Enter sends where there is a real keyboard; Shift and Enter makes a new line.
box.addEventListener('keydown', (e) => { if (e.target.id === 'of-text' && e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); sendChat(e.target.value); } });

// ---------- Boosts. The sheet always shows the newest data; an approval sends back the amounts it showed.
function paintBoosts() {
  const html = boostSheet(data);
  if (open?.kind === 'boosts') { open.data = data; if (open.html === html) return; const y = $('.of-body', box)?.scrollTop || 0; open.html = html; box.innerHTML = html; $('.of-body', box)?.scrollTo(0, y); return; }
  open = { opener: open?.opener, data }; show('boosts', html, { html });
}
async function boost(b, path, body, wait) {
  if (busy) return;
  busy = true; $('.of-err', box)?.remove();
  const buttons = [...box.querySelectorAll('button')].filter((x) => !x.disabled); const was = b.textContent;
  for (const x of buttons) x.disabled = true;
  if (wait) b.textContent = wait;
  let out; let bad;
  try { out = await call(`/admin/office/boosts/${path}`, body); } catch (e) { bad = e; }
  await refresh().catch(() => {});
  busy = false;
  if (open?.kind === 'boosts') {
    for (const x of buttons) x.disabled = false;
    b.textContent = was;
    if (!bad) open.html = '';
    paintBoosts(); // after a refusal too, when something changed meanwhile
  }
  if (!bad) say(out.message); else if (open?.kind === 'boosts') fail(bad); else say(bad.message);
}
box.addEventListener('submit', (e) => {
  const f = e.target.closest('.of-bf'); if (!f) return;
  e.preventDefault();
  boost($('[type="submit"]', f), `${f.dataset.v}/change`, { rev: f.dataset.rev, ...Object.fromEntries(new FormData(f)) });
});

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
  agent(b) { const k = b.dataset.v; if (k === 'manager' && data.posts.length && !data.agents.find((a) => a.key === k)?.unread) showPost(0); else if (k === 'analyst' && data.boosts?.pending.length && !data.agents.find((a) => a.key === k)?.unread) paintBoosts(); else showAgent(k); },
  boosts() { paintBoosts(); },
  bpanel(b) { const li = b.closest('[data-boost]'); for (const n of li.querySelectorAll('[data-p]')) n.hidden = n.dataset.p !== b.dataset.v; li.querySelector(`[data-p="${b.dataset.v}"]`)?.querySelector('input, button')?.focus(); },
  bok(b) { boost(b, `${b.dataset.v}/approve`, { rev: b.dataset.rev, cents: b.dataset.cents, days: b.dataset.days }, 'Эхлүүлж байна…'); },
  bno(b) { boost(b, `${b.dataset.v}/decline`, { go: '1' }); },
  bstop(b) { boost(b, `${b.dataset.v}/stop`, { go: '1' }, 'Зогсоож байна…'); },
  bfind(b) { boost(b, 'suggest', { go: '1' }, 'Analyst сонгож байна…'); },
  tab(b) { showAgent(open.key, b.dataset.v); },
  talk(b) { showAgent(b.dataset.v, 'chat'); },
  ask(b) { sendChat(b.textContent); },
  draft(b) { const i = data.posts.findIndex((p) => p.id === Number(b.dataset.v)); if (i < 0) return; open = { opener: open?.opener, data }; showPost(i); },
  async drop(b) {
    b.disabled = true;
    try { await call(`/admin/office/tasks/${b.dataset.v}/cancel`, { go: '1' }); await loadChat(); } catch (e) { b.disabled = false; fail(e); }
  },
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
      showAgent(key, 'work');
      say(out.message);
    } catch (e) { b.disabled = false; fail(e); } finally { busy = false; }
  },
  async study(b) {
    if (busy) return;
    busy = true; b.disabled = true; b.textContent = 'Судалж байна…';
    const key = b.dataset.v;
    try {
      const out = await call(`/admin/office/${key}/study`, { go: '1' });
      await refresh().catch(() => {});
      showAgent(key, 'work'); say(out.message);
    } catch (e) { b.disabled = false; b.textContent = 'Одоо судлуулах'; fail(e); } finally { busy = false; }
  },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('#of-scene [data-a],#of-dlg [data-a]');
  if (b && !b.disabled) { toast.replaceChildren(); if (root.contains(b)) pressed = sel(b); ACT[b.dataset.a]?.(b); }
});

// ---------- Talk: the one who passed something on walks over and says it. Real exchanges only (data.talk), the new
// ones first, then the last seven days again, each with the day and time it happened.
const layer = $('#of-layer');
let walking = false; let redraw = false; let turn = -1; let lastPair = '';
const told = new Set(data.talk.map((x) => x.key));
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const desk = (k) => $(`.of-p[data-v="${CSS.escape(k)}"]`, root);
const inView = (n) => { const r = n.getBoundingClientRect(); return r.bottom > 80 && r.top < innerHeight - 120; };
function nextTalk() {
  const ok = (x) => desk(x.from) && desk(x.to) && x.text && inView(desk(x.from)) && inView(desk(x.to));
  const fresh = data.talk.find((x) => !told.has(x.key));
  if (fresh) { told.add(fresh.key); if (ok(fresh)) return fresh; }
  const list = [...data.talk].reverse().slice(0, 20);
  // Two other people than last time where there are any.
  for (const other of [true, false]) for (let i = 1; i <= list.length; i++) { const n = (turn + i) % list.length; if (ok(list[n]) && !(other && lastPair === `${list[n].from}-${list[n].to}`)) { turn = n; return list[n]; } }
  return null;
}
function bubble(text, when, at, W) {
  const b = Object.assign(document.createElement('div'), { className: 'of-bubble' });
  if (when) b.append(Object.assign(document.createElement('time'), { textContent: when }));
  b.append(text.length > 130 ? `${text.slice(0, 128).trimEnd()}…` : text);
  layer.append(b);
  const w = b.offsetWidth; const left = Math.max(4, Math.min(W - w - 4, at.x - w / 2));
  b.style.left = `${left}px`; b.style.top = `${Math.max(4, at.y - b.offsetHeight - 12)}px`;
  b.style.setProperty('--tip', `${Math.max(14, Math.min(w - 14, at.x - left))}px`);
  return b;
}
const readTime = (t) => 2200 + Math.min(130, t.length) * 45;
async function play(x) {
  walking = true;
  lastPair = `${x.from}-${x.to}`;
  const a = desk(x.from); const b = desk(x.to); const box0 = layer.getBoundingClientRect();
  const A = $('svg', a).getBoundingClientRect(); const B = $('svg', b).getBoundingClientRect();
  const w = A.width * 0.72; const h = w * 154 / 104;
  const side = A.left + A.width / 2 <= B.left + B.width / 2 ? -1 : 1; // stops on the side they come from
  const p0 = { x: A.left - box0.left + (A.width - w) / 2, y: A.bottom - box0.top - h };
  const p1 = { x: Math.max(0, Math.min(box0.width - w, B.left - box0.left + (B.width - w) / 2 + side * B.width * 0.6)), y: B.bottom - box0.top - h + 6 };
  const f = Object.assign(document.createElement('div'), { className: 'of-walker', innerHTML: walker(x.from, x.id ? x : null) });
  Object.assign(f.style, { width: `${w}px`, height: `${h}px` });
  const at = (p) => `translate(${p.x}px,${p.y}px)`;
  const go = async (from, to) => {
    f.classList.add('of-go2');
    await f.animate([{ transform: at(from) }, { transform: at(to) }], { duration: Math.max(900, Math.min(3200, Math.hypot(to.x - from.x, to.y - from.y) * 5)), easing: 'ease-in-out', fill: 'forwards' }).finished.catch(() => {});
    f.classList.remove('of-go2');
  };
  try {
    a.classList.add('of-away'); f.style.transform = at(p0); layer.append(f);
    await go(p0, p1);
    const one = bubble(x.text, x.when, { x: p1.x + w / 2, y: p1.y }, box0.width);
    await wait(readTime(x.text)); one.remove();
    if (x.reply) {
      const two = bubble(x.reply, '', { x: B.left - box0.left + B.width / 2, y: B.top - box0.top }, box0.width);
      await wait(readTime(x.reply)); two.remove();
    }
    await go(p1, p0);
  } finally {
    layer.replaceChildren(); a.classList.remove('of-away');
    walking = false;
    if (redraw) { redraw = false; draw(); }
  }
}
async function talkLoop() {
  for (;;) {
    await wait(3500);
    if (document.hidden || dlg.open || busy || still()) continue;
    const x = nextTalk();
    if (x) await play(x).catch((e) => console.error(e));
  }
}
talkLoop();

// ---------- Movement switch, remembered on this device
const stop = $('#of-still');
const setStill = (on) => { root.classList.toggle('of-still', on); stop.setAttribute('aria-pressed', String(on)); stop.textContent = on ? 'Хөдөлгөөн асаах' : 'Хөдөлгөөн зогсоох'; };
let saved = false; try { saved = localStorage.getItem('of-still') === '1'; } catch { /* private window */ }
setStill(saved);
stop.onclick = () => { const on = !root.classList.contains('of-still'); setStill(on); try { localStorage.setItem('of-still', on ? '1' : '0'); } catch { /* private window */ } };
