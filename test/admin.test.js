import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import express from 'express';

import { createAdminRouter, safeNext } from '../src/admin.js';
import { layout } from '../src/admin/ui.js';
import { createBotActions, replyWindowLeft } from '../src/bot/actions.js';
import { createSettings } from '../src/bot/settings.js';

function fakes() {
  const now = new Date();
  const conv = { id: 1, page_id: 'P1', psid: '555', brand: 'chipmo', status: 'bot', paused_until: null, updated_at: now };
  const msgs = [{ role: 'user', text: 'hi <b>', created_at: now }];
  const calls = [];
  const store = {
    async stats() { return { user_messages: 1, bot_messages: 1, staff_messages: 0, ai_calls: 1, input_tokens: 10, output_tokens: 5, leads: 1, active_conversations: 1, human_conversations: 0 }; },
    async usageByModel() { return [{ model: 'claude-haiku-5-5', calls: 3, input_tokens: 1000000, output_tokens: 200000 }, { model: 'claude-sonnet-5-5', calls: 1, input_tokens: 10000, output_tokens: 1000 }]; },
    async daily() { return [{ day: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), user_messages: 1, bot_messages: 1, ai_calls: 1 }]; },
    async dailyUsage() { return [{ day: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), model: 'claude-haiku-5-5', input_tokens: 1000, output_tokens: 500 }]; },
    async listEvents({ resolved }) { return resolved ? [] : [{ id: 7, conversation_id: 1, kind: 'unknown', question: 'Ажлын цаг <x>?', detail: 'алга', created_at: now, page_name: 'Chipmo' }]; },
    async getEvent(id) { return { id, conversation_id: 1, kind: 'unknown', question: 'Ажлын цаг <x>?', created_at: now, brand: 'chipmo' }; },
    async reopenEvent(id) { calls.push(['reopen', id]); return true; },
    async resolveEvent(id) { calls.push(['resolve', id]); return true; },
    async handoffAnswers() { return [{ conversation_id: 1, asked: new Date(Date.now() - 3600_000), answered: new Date(Date.now() - 3000_000) }, { conversation_id: 2, asked: new Date(Date.now() - 600_000), answered: null }]; },
    async leadFunnel() { return [{ status: 'new', n: 1, value: 0 }, { status: 'won', n: 2, value: 5000000 }, { status: 'lost', n: 1, value: 0 }]; },
    async updateLead(id, v) { calls.push(['lead', id, v]); return id === 5; },
    saved: new Map(),
    audits: [],
    users: [],
    async audit(e) { this.audits.push(e); },
    async listAudit() { return this.audits.map((a, i) => ({ id: i + 1, ...a, user_name: a.userName, created_at: new Date() })).reverse(); },
    async getUser(id) { const u = this.users.find((x) => x.id === id); return u ? { ...u } : null; },
    async getUserForLogin(name) { return this.users.find((x) => x.username === name.toLowerCase()) || null; },
    async listUsers() { return this.users.map(({ password_hash, ...u }) => u); },
    async createUser(u) { if (this.users.some((x) => x.username === u.username)) return null; const id = this.users.length + 1; this.users.push({ id, username: u.username, name: u.name, role: u.role, active: true, password_hash: u.passwordHash }); return { id }; },
    async updateUser(id, v) { const u = this.users.find((x) => x.id === id); if (!u) return false; if (v.role) u.role = v.role; if (v.active !== undefined && v.active !== null) u.active = v.active; if (v.passwordHash) u.password_hash = v.passwordHash; return true; },
    async touchLogin() {},
    files: [{ id: 1, name: 'katalog.pdf', mime: 'application/pdf', kind: 'file', size: 2048, created_by: 'Эзэмшигч', created_at: new Date(), data: Buffer.from('%PDF-1') }],
    async listFiles() { return this.files.map(({ data, ...f }) => f); },
    async getFile(id) { return this.files.find((f) => f.id === id) || null; },
    async addFile(f) { const same = this.files.find((x) => x.sha1 === f.sha1); if (same) return { id: same.id, existed: true }; const id = this.files.length + 1; this.files.push({ id, ...f, created_by: f.createdBy, created_at: new Date() }); return { id }; },
    async deleteFile(id) { const n = this.files.length; this.files = this.files.filter((f) => f.id !== id); return this.files.length < n; },
    async getUserByFb(fbId) { return this.users.find((x) => x.fb_id === fbId) || null; },
    async requestFbUser({ fbId, name }) { if (this.users.some((x) => x.fb_id === fbId)) return null; const id = this.users.length + 1; this.users.push({ id, username: `fb_${fbId}`, name, role: 'staff', active: false, pending: true, fb_id: fbId, password_hash: null, created_at: new Date() }); return { id }; },
    async decideUser(id, { approve, role }) { const u = this.users.find((x) => x.id === id && x.pending); if (!u) return false; u.pending = false; u.active = !!approve; if (role) u.role = role; return true; },
    async getSetting(k) { return this.saved.get(k) ?? null; },
    async setSetting(k, v) { this.saved.set(k, v); calls.push(['setting', k]); },
    async listConversations() { return [{ ...conv, page_name: 'Chipmo', last_message: 'hi <b>' }]; },
    async getConversation(id) { return id === 1 ? conv : null; },
    async recentMessages() { return msgs; },
    async listLeads() { return [{ page_id: 'P1', psid: '555', brand: 'chipmo', name: '=HYPERLINK("x")', phone: '9911', company: 'A', need: 'RFID', created_at: now }]; },
    async lastUserMessageAt() { return now; },
    async addMessage(id, role, text) { msgs.push({ role, text, created_at: new Date() }); calls.push(['add', role, text]); },
    async setStatus(id, status, until) { conv.status = status; conv.paused_until = until; calls.push(['status', status]); },
    async deleteUserData() { return { messages: 1, leads: 1 }; },
  };
  const messenger = {
    async sendText(pageId, psid, text) { calls.push(['send', pageId, psid, text]); },
    async diagnose() { return { subscribed_apps: [{ name: 'pages-mcp', fields: ['messages'] }], messenger_profile: { ice_breakers: [{ call_to_actions: [{ question: 'Үнэ?' }] }] } }; },
    async recentThreads() { return [{ updated_time: now.toISOString(), psid: '555', name: 'Bat', owner_app_id: '999' }]; },
    async setIceBreakers(pageId, qs) { calls.push(['ice', pageId, qs]); },
    async takeThreadControl(pageId, psid) { calls.push(['take', pageId, psid]); },
    async subscribePage(pageId, opts = {}) { calls.push(['sub', pageId, !!opts.feed]); },
  };
  const actions = createBotActions({ store, messenger, pauseHours: 24 });
  return { store, messenger, actions, calls };
}

async function start() {
  const f = fakes();
  const app = express();
  app.use(createAdminRouter({ secret: 's3cret', sessionKey: Buffer.alloc(32, 7), ...f, settings: createSettings({ store: f.store, env: {} }), notify: { async diagnose() { return { bot: '@ChipmoBot', chatId: '-55', error: 'Bad Request: chat not found', hint: 'нэмэгдээгүй <x>' }; }, lastResult: () => null, async send() { return false; } }, brandForPage: (id) => (id === 'P1' ? { priceOffer: true } : null), listPages: async () => [{ id: 'P1', name: 'Chipmo' }], appId: '111',
    publicBase: 'https://dash.example',
    appHooks: { subs: [{ object: 'page', callbackUrl: 'https://dash.example/webhooks/messenger', fields: ['messages', 'messaging_postbacks'] }],
      async list() { return this.subs; },
      async addFeed(cb) { const p = this.subs[0]; p.fields = [...p.fields, 'feed']; f.calls.push(['app_feed', p.callbackUrl || cb]); return { callbackUrl: p.callbackUrl, fields: p.fields }; } },
    fbLogin: { appId: '111', graphVersion: 'v21.0',
      async exchange(code, redirectUri) { f.calls.push(['fb_exchange', code, redirectUri]); if (code === 'bad') throw new Error('expired'); return { access_token: `tok-${code}` }; },
      async me(token) { return token === 'tok-c1' ? { id: '9001', name: 'Дөлгөөн <b>' } : { id: '9002', name: 'Bat' }; } } }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie, origin = base) => fetch(base + path, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin, ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams(body).toString(),
  });
  const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  return { ...f, server, base, post, get };
}

test('admin requires login and accepts only the right secret', async () => {
  const t = await start();
  try {
    assert.equal((await t.get('/admin')).headers.get('location'), '/admin/login');
    const bad = await t.post('/admin/login', { secret: 'nope' });
    assert.equal(bad.headers.get('location'), '/admin/login?err=1');
    const ok = await t.post('/admin/login', { secret: 's3cret' });
    const cookie = ok.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
    const sess = cookie.split(';')[0];
    const home = await t.get('/admin', sess);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.ok(html.includes('Өнөөдөр'));
    assert.ok(html.includes('hi &lt;b&gt;'), 'customer text is escaped');
    assert.ok(html.includes('claude-haiku-5-5') && html.includes('$0.2000'), 'haiku: 1M in x $0.10 + 0.2M out x $0.50');
    assert.ok(html.includes('$0.0300'), 'sonnet: 10k in x $2 + 1k out x $10');
    assert.equal((await t.get('/admin', 'admin_session=123.forged')).status, 303);
  } finally { t.server.close(); }
});

test('admin actions: reply pauses the bot, cross-site POST is refused, CSV is safe', async () => {
  const t = await start();
  try {
    const sess = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await t.post('/admin/c/1/reply', { text: 'Сайн байна уу' }, sess, 'https://evil.example')).status, 403);
    const r = await t.post('/admin/c/1/reply', { text: 'Сайн байна уу' }, sess);
    assert.match(r.headers.get('location'), /^\/admin\/c\/1\?ok=/);
    assert.deepEqual(t.calls.find((c) => c[0] === 'send'), ['send', 'P1', '555', 'Сайн байна уу']);
    assert.ok(t.calls.some((c) => c[0] === 'status' && c[1] === 'human'));
    await t.post('/admin/c/1/resume', {}, sess);
    assert.deepEqual(t.calls.at(-1), ['status', 'bot']);
    await t.post('/admin/pages/P1/take', { psid: '555' }, sess);
    assert.deepEqual(t.calls.at(-1), ['take', 'P1', '555']);
    assert.equal((await t.post('/admin/pages/OTHER/take', { psid: '555' }, sess)).status, 404);
    await t.post('/admin/pages/P1/ice', { q0: 'A?', a0: 'Хариулт A', att0: 'file:1', q1: '', a1: 'lost', q2: 'B?', a2: '', att2: 'file:42' }, sess);
    assert.deepEqual(t.calls.findLast((c) => c[0] === 'ice'), ['ice', 'P1', ['A?', 'B?']]);
    assert.deepEqual(t.store.saved.get('ice_answers:P1'), [{ question: 'A?', text: 'Хариулт A', attachments: ['file:1'] }, { question: 'B?', text: '', attachments: [] }], 'a file that does not exist is dropped');
    const csv = await (await t.get('/admin/leads?format=csv', sess)).text();
    assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), 'formula is neutralised');
    const pages = await (await t.get('/admin/pages', sess)).text();
    assert.ok(pages.includes('Өөр апп 999'));
    assert.ok(pages.includes('name="a0"'), 'answer boxes are shown');
  } finally { t.server.close(); }
});

test('admin origin check: Origin null on login, the proxied public host, and a bad origin', async () => {
  const t = await start();
  const raw = (path, headers, body = {}) => fetch(t.base + path, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body).toString(),
  });
  try {
    const login = await raw('/admin/login', { origin: 'null' }, { secret: 's3cret' });
    assert.equal(login.status, 303, 'login works when the browser sends Origin: null');
    const sess = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await raw('/admin/c/1/resume', { origin: 'null', cookie: sess })).status, 403, 'Origin null with no Referer is refused after login');
    const viaReferer = await raw('/admin/c/1/resume', { origin: 'null', referer: `${t.base}/admin/c/1`, cookie: sess });
    assert.equal(viaReferer.status, 303, 'Origin null falls back to a same-site Referer');
    const proxied = await raw('/admin/c/1/resume', { origin: 'https://public.example', 'x-forwarded-host': 'public.example', cookie: sess });
    assert.equal(proxied.status, 303, 'the public host from the proxy is accepted');
    assert.equal((await raw('/admin/c/1/resume', { origin: 'https://evil.example', 'x-forwarded-host': 'public.example', cookie: sess })).status, 403);
    assert.equal((await t.get('/admin/login')).headers.get('referrer-policy'), 'same-origin');
  } finally { t.server.close(); }
});

test('admin questions page, overview charts and the new layout', async () => {
  const t = await start();
  try {
    const sess = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    const q = await (await t.get('/admin/questions', sess)).text();
    assert.ok(q.includes('Ажлын цаг &lt;x&gt;?'), 'question text is escaped');
    assert.ok(q.includes('/admin/questions/7/resolve'));
    const r = await t.post('/admin/questions/7/resolve', {}, sess);
    assert.match(r.headers.get('location'), /^\/admin\/questions\?undo=7&ok=/);
    assert.deepEqual(t.calls.at(-1), ['resolve', 7]);
    assert.equal((await t.post('/admin/questions/abc/resolve', {}, sess)).status, 400);
    const home = await (await t.get('/admin', sess)).text();
    assert.ok(home.includes('<svg viewBox'), 'charts are drawn');
    assert.ok(home.includes('class="side"') && home.includes('class="tabs-m"'), 'sidebar and phone tabs');
    const inbox = await (await t.get('/admin/c/1', sess)).text();
    assert.ok(inbox.includes('inbox has-conv') && inbox.includes('hi &lt;b&gt;'));
    assert.equal((await t.get('/admin/c/99', sess)).status, 404);
  } finally { t.server.close(); }
});

test('admin auto replies: shows the settings, saves them and subscribes the page to comments', async () => {
  const t = await start();
  try {
    const sess = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    const html = await (await t.get('/admin/auto', sess)).text();
    assert.ok(html.includes('chipmo-une-sanal-11.png') && html.includes('Comment to message'));
    assert.ok(html.includes('@ChipmoBot') && html.includes('chat not found') && html.includes('нэмэгдээгүй &lt;x&gt;'), 'Telegram diagnosis shown and escaped');
    assert.match((await t.post('/admin/notify/test', {}, sess)).headers.get('location'), /err=/);
    const body = new URLSearchParams([['firstMessage', 'on'], ['comments', 'on'], ['att_first', 'bizpro:4'], ['att_first', 'file:1'], ['att_first', 'bizpro:1'], ['att_comment', 'bizpro:2'], ['frequencyDays', '3'], ['keywords', 'үнэ, <b>'], ['commentText', 'Сайн уу'], ['commentButton', 'Үнэ']]);
    const r = await fetch(`${t.base}/admin/auto`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: t.base, cookie: sess }, body: body.toString() });
    assert.match(r.headers.get('location'), /^\/admin\/auto\?ok=/);
    const v = t.store.saved.get('auto_reply');
    assert.deepEqual([v.firstMessage, v.comments, v.attachments, v.commentAttachments, v.frequencyDays, v.keywords], [true, true, ['bizpro:4', 'file:1', 'bizpro:1'], ['bizpro:2'], 3, ['үнэ', '<b>']]);
    assert.deepEqual(t.calls.at(-1), ['app_feed', 'https://dash.example/webhooks/messenger'], 'saving with comments on adds feed to the app');
    assert.ok(t.calls.some((c) => c[0] === 'sub' && c[1] === 'P1' && c[2] === true));
    assert.match(decodeURIComponent(r.headers.get('location')), /Meta аппад коммент/);
    const again = await (await t.get('/admin/auto', sess)).text();
    assert.ok(again.includes('үнэ, &lt;b&gt;'), 'keywords are escaped');
    assert.ok(again.includes('коммент (feed) холбогдсон') && !again.includes('form="appfeed"'));
    assert.match((await t.post('/admin/auto/app-feed', {}, sess)).headers.get('location'), /ok=/);
    assert.equal(t.calls.filter((c) => c[0] === 'app_feed').length, 1, 'not added twice');
    assert.ok(again.indexOf('value="bizpro:4"') < again.indexOf('value="file:1"') && again.includes('katalog.pdf'), 'saved order is shown');
    const off = await fetch(`${t.base}/admin/auto`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: t.base, cookie: sess }, body: 'frequencyDays=7' });
    assert.equal(off.status, 303);
    assert.deepEqual([t.store.saved.get('auto_reply').firstMessage, t.store.saved.get('auto_reply').comments, t.store.saved.get('auto_reply').attachments], [false, false, []]);
  } finally { t.server.close(); }
});

test('admin leads: pipeline status, value and note are saved and validated', async () => {
  const t = await start();
  try {
    const sess = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    const html = await (await t.get('/admin/leads', sess)).text();
    assert.ok(html.includes('5,000,000₮') && html.includes('67%'), 'won value and conversion');
    const ok = await t.post('/admin/leads/5', { status: 'won', value: '1,250,000₮', note: 'гэрээ' }, sess);
    assert.match(ok.headers.get('location'), /^\/admin\/leads\?ok=/);
    assert.deepEqual(t.calls.at(-1), ['lead', 5, { status: 'won', valueMnt: 1250000, note: 'гэрээ' }]);
    assert.match((await t.post('/admin/leads/5', { status: 'hacked' }, sess)).headers.get('location'), /err=/);
    assert.match((await t.post('/admin/leads/5', { status: 'won', value: '12abc' }, sess)).headers.get('location'), /err=/);
    const home = await (await t.get('/admin', sess)).text();
    assert.ok(home.includes('10 мин') && home.includes('Хариу хүлээж буй'), 'staff response median shown');
    const csv = await (await t.get('/admin/leads?format=csv', sess)).text();
    assert.ok(csv.startsWith('date,brand,name,phone,company,need,status,value_mnt,note'), 'BOM is dropped by fetch; header has the pipeline columns');
  } finally { t.server.close(); }
});

test('staff accounts: owner adds staff, staff log in with their own password, limited rights, audit log', async () => {
  const t = await start();
  const form = (path, body, cookie) => fetch(t.base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: t.base, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body).toString() });
  try {
    const owner = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    assert.match((await form('/admin/users', { name: 'Сүхбат', username: 'Sukhbat', password: 'short', role: 'staff' }, owner)).headers.get('location'), /err=/, 'weak password refused');
    assert.match((await form('/admin/users', { name: 'Сүхбат', username: 'sukhbat', password: 'chipmo2026sales', role: 'staff' }, owner)).headers.get('location'), /ok=/);
    assert.match((await form('/admin/users', { name: 'X', username: 'sukhbat', password: 'chipmo2026sales', role: 'staff' }, owner)).headers.get('location'), /err=/, 'duplicate username');
    assert.ok(t.store.users[0].password_hash.startsWith('scrypt:') && !t.store.users[0].password_hash.includes('chipmo2026sales'));

    assert.equal((await form('/admin/login', { username: 'sukhbat', secret: 'wrong-password1' })).headers.get('location'), '/admin/login?err=1');
    const staff = (await form('/admin/login', { username: 'SUKHBAT', secret: 'chipmo2026sales' })).headers.get('set-cookie').split(';')[0];
    const home = await (await t.get('/admin', staff)).text();
    assert.ok(home.includes('Сүхбат') && !home.includes('href="/admin/auto"') && !home.includes('href="/admin/users"'), 'staff sees their name and no owner sections');
    assert.equal((await t.get('/admin/auto', staff)).status, 403);
    assert.equal((await t.get('/admin/users', staff)).status, 403);
    assert.equal((await form('/admin/c/1/delete', {}, staff)).status, 403);
    assert.equal((await t.get('/admin/c/1', staff)).status, 200);

    await form('/admin/c/1/reply', { text: 'Сайн байна уу' }, staff);
    assert.deepEqual(t.calls.find((c) => c[0] === 'add' && c[1] === 'staff'), ['add', 'staff', 'Сайн байна уу']);
    const audit = await (await t.get('/admin/audit', owner)).text();
    assert.ok(audit.includes('Хариу бичсэн') && audit.includes('Сүхбат') && audit.includes('Ажилтан нэмсэн'));

    await form('/admin/users/1', { role: 'staff' }, owner); // active box unticked -> deactivated
    assert.equal(t.store.users[0].active, false);
    assert.equal((await t.get('/admin', staff)).headers.get('location'), '/admin/login', 'a deactivated account is logged out');
    assert.equal((await form('/admin/login', { username: 'sukhbat', secret: 'chipmo2026sales' })).headers.get('location'), '/admin/login?err=1');
  } finally { t.server.close(); }
});

test('login attempts are limited', async () => {
  const t = await start();
  try {
    for (let i = 0; i < 10; i++) await t.post('/admin/login', { secret: `nope${i}` });
    assert.equal((await t.post('/admin/login', { secret: 's3cret' })).headers.get('location'), '/admin/login?err=locked');
  } finally { t.server.close(); }
});


test('Facebook login: a first login waits for the owner, who approves it', async () => {
  const t = await start();
  const sent = [];
  try {
    const login = await (await t.get('/admin/login')).text();
    assert.ok(login.includes('href="/admin/login/facebook"') && login.includes('Facebook-ээр нэвтрэх'));
    const go = await t.get('/admin/login/facebook');
    const to = new URL(go.headers.get('location'));
    assert.equal(to.host, 'www.facebook.com');
    assert.equal(to.searchParams.get('scope'), 'public_profile,pages_show_list', 'a Business app needs a permission besides public_profile');
    assert.equal(to.searchParams.get('redirect_uri'), 'https://dash.example/admin/login/facebook/callback');
    const state = to.searchParams.get('state');
    const stateCookie = go.headers.get('set-cookie').split(';')[0];
    assert.match(stateCookie, /^admin_fbstate=[0-9a-f]{32}$/);

    // wrong or missing state: refused, Facebook is never asked
    assert.equal((await t.get(`/admin/login/facebook/callback?code=c1&state=${state}`)).headers.get('location'), '/admin/login?fb=error');
    assert.equal((await t.get('/admin/login/facebook/callback?code=c1&state=x', 'admin_fbstate=y')).headers.get('location'), '/admin/login?fb=error');
    assert.ok(!t.calls.some((c) => c[0] === 'fb_exchange'));
    assert.equal((await t.get(`/admin/login/facebook/callback?error=access_denied&state=${state}`, stateCookie)).headers.get('location'), '/admin/login?fb=cancel');

    // first login -> a pending request, no session
    const first = await t.get(`/admin/login/facebook/callback?code=c1&state=${state}`, stateCookie);
    assert.equal(first.headers.get('location'), '/admin/login?fb=pending');
    assert.ok(!String(first.headers.get('set-cookie')).includes('admin_session=1'));
    assert.deepEqual(t.calls.find((c) => c[0] === 'fb_exchange'), ['fb_exchange', 'c1', 'https://dash.example/admin/login/facebook/callback']);
    const req = t.store.users.find((u) => u.fb_id === '9001');
    assert.ok(req.pending && !req.active);
    assert.ok(t.store.audits.some((a) => a.action === 'fb_request'));
    // asking again does not add a second request
    await t.get(`/admin/login/facebook/callback?code=c1&state=${state}`, stateCookie);
    assert.equal(t.store.users.filter((u) => u.fb_id === '9001').length, 1);

    // the owner sees the request (escaped) and approves it as staff
    const owner = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    const staffPage = await (await t.get('/admin/users', owner)).text();
    assert.ok(staffPage.includes('Нэвтрэх хүсэлт') && staffPage.includes('Дөлгөөн &lt;b&gt;') && !staffPage.includes('Дөлгөөн <b>'));
    assert.match((await t.post(`/admin/users/${req.id}/decide`, { decision: 'approve', role: 'staff' }, owner)).headers.get('location'), /ok=/);
    assert.ok(req.active && !req.pending && req.role === 'staff');
    assert.match((await t.post(`/admin/users/${req.id}/decide`, { decision: 'approve' }, owner)).headers.get('location'), /err=/, 'decided only once');

    // now Facebook login works: a page that moves on to /admin, with a session cookie
    const ok = await t.get(`/admin/login/facebook/callback?code=c1&state=${state}`, stateCookie);
    assert.equal(ok.status, 200);
    assert.ok((await ok.text()).includes('url=/admin'));
    const session = ok.headers.getSetCookie().find((c) => c.startsWith('admin_session='));
    assert.ok(session && session.includes('SameSite=Strict'));
    const home = await (await t.get('/admin', session.split(';')[0])).text();
    assert.ok(home.includes('Дөлгөөн &lt;b&gt;'));
    assert.equal((await t.get('/admin/users', session.split(';')[0])).status, 403, 'staff, not owner');

    // a rejected person stays out; a failed exchange is an error
    await t.get(`/admin/login/facebook/callback?code=c2&state=${state}`, stateCookie);
    const bat = t.store.users.find((u) => u.fb_id === '9002');
    await t.post(`/admin/users/${bat.id}/decide`, { decision: 'reject' }, owner);
    assert.equal((await t.get(`/admin/login/facebook/callback?code=c2&state=${state}`, stateCookie)).headers.get('location'), '/admin/login?fb=off');
    assert.equal((await t.get(`/admin/login/facebook/callback?code=bad&state=${state}`, stateCookie)).headers.get('location'), '/admin/login?fb=error');
    // a Facebook account has no password: password login with its username fails
    assert.equal((await t.post('/admin/login', { username: 'fb_9001', secret: '' })).headers.get('location'), '/admin/login?err=1');
    void sent;
  } finally { t.server.close(); }
});


test('admin files: owner uploads an image or PDF, the type is checked, staff cannot reach them', async () => {
  const t = await start();
  try {
    const owner = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    const up = (bytes, name, cookie = owner, origin = t.base) => fetch(`${t.base}/admin/files`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': encodeURIComponent(name), origin, cookie }, body: bytes });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
    const r = await up(png, 'Үнэ 2026.png');
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual([j.name, j.kind, j.existed], ['Үнэ 2026.png', 'image', false]);
    assert.equal((await (await up(png, 'again.png')).json()).existed, true, 'same bytes are stored once');
    const bad = await up(Buffer.from('<svg onload=alert(1)>'), 'x.png');
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /PNG, JPG, GIF/);
    assert.equal((await up(png, 'x.png', owner, 'https://evil.example')).status, 403, 'cross-site upload refused');
    const got = await t.get(`/admin/files/${j.id}`, owner);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
    assert.equal((await t.get(`/admin/files/${j.id}`)).headers.get('location'), '/admin/login?next=%2Fadmin%2Ffiles%2F2', 'needs login');
    assert.ok(t.store.audits.some((a) => a.action === 'file_upload'));
    // staff
    await t.post('/admin/users', { name: 'Сүхбат', username: 'sukhbat', password: 'chipmo2026sales', role: 'staff' }, owner);
    const staff = (await t.post('/admin/login', { username: 'sukhbat', secret: 'chipmo2026sales' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await t.get(`/admin/files/${j.id}`, staff)).status, 403);
    assert.equal((await up(png, 'y.png', staff)).status, 403);
    // delete
    assert.match((await t.post(`/admin/files/${j.id}/delete`, {}, owner)).headers.get('location'), /ok=/);
    assert.equal((await t.get(`/admin/files/${j.id}`, owner)).status, 404);
  } finally { t.server.close(); }
});

// Runs the page's own script with a stub document and returns its submit handler.
function submitHandler(confirmed = true) {
  const js = layout('x', '').match(/<script>([\s\S]*?)<\/script>/)[1];
  const on = {}; const asked = [];
  const document = { documentElement: { dataset: {} }, addEventListener: (k, fn) => { on[k] = fn; }, querySelector: () => null, querySelectorAll: () => [] };
  vm.runInNewContext(js, { document, localStorage: { getItem: () => null }, setTimeout, confirm: (q) => { asked.push(q); return confirmed; } });
  on.DOMContentLoaded();
  const submit = (buttons, submitter, elements = {}) => {
    const e = { defaultPrevented: false, submitter, target: { elements, querySelectorAll: () => buttons }, preventDefault() { this.defaultPrevented = true; } };
    on.submit(e);
    return e;
  };
  return { submit, asked };
}

test('forms: the pressed button stays enabled while the browser builds the form data', async () => {
  const h = submitHandler();
  const approve = { value: 'approve', disabled: false }; const reject = { value: 'reject', disabled: false };
  h.submit([approve, reject], approve);
  assert.equal(approve.disabled, false, 'a disabled button would lose decision=approve');
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(approve.disabled && reject.disabled, 'then both are off, so a second click sends nothing');
});

test('forms: approving with no time asks first, because the post goes public at once', () => {
  const approve = { value: 'approve' }; const reject = { value: 'reject' };
  const no = submitHandler(false);
  assert.equal(no.submit([approve], approve, { schedule_at: { value: '' } }).defaultPrevented, true);
  assert.equal(no.asked.length, 1);
  assert.equal(no.submit([approve], approve, { schedule_at: { value: '2027-01-03T20:00' } }).defaultPrevented, false);
  assert.equal(no.submit([reject], reject, { schedule_at: { value: '' } }).defaultPrevented, false);
  assert.equal(no.submit([approve], approve, {}).defaultPrevented, false, 'a staff request has no time');
  assert.equal(no.asked.length, 1);
});

test('staff request: a form without a decision neither approves nor rejects', async () => {
  const t = await start();
  try {
    const owner = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    await t.store.requestFbUser({ fbId: '77', name: 'Сүхбат' });
    const u = t.store.users[0];
    assert.match((await t.post('/admin/users/1/decide', { role: 'staff' }, owner)).headers.get('location'), /err=/);
    assert.ok(u.pending && !u.active, 'still waiting');
    assert.match((await t.post('/admin/users/1/decide', { role: 'staff', decision: 'approve' }, owner)).headers.get('location'), /ok=/);
    assert.ok(!u.pending && u.active);
  } finally { t.server.close(); }
});

test('phone tabs: the owner gets approvals with a count, staff get questions', () => {
  const tabs = (html) => html.match(/<nav class="tabs-m">([\s\S]*?)<\/nav>/)[1];
  const badges = { chats: 2, questions: 4, approvals: 8 };
  const owner = tabs(layout('x', '', { user: { name: 'A', role: 'owner' }, badges }));
  assert.match(owner, /href="\/admin\/approvals"[\s\S]*?<span class="count">8<\/span>/);
  assert.match(owner, /href="\/admin\/conversations"[\s\S]*?<span class="count">2<\/span>/);
  assert.ok(!owner.includes('/admin/questions') && owner.includes('count dot'), 'questions wait behind the menu');
  const staff = tabs(layout('x', '', { user: { name: 'B', role: 'staff' }, badges }));
  assert.ok(!staff.includes('/admin/approvals') && staff.includes('/admin/questions'));
});

test('safeNext: only our own /admin pages', () => {
  for (const ok of ['/admin/approvals?post=12', '/admin/c/5', '/admin?ok=1']) assert.equal(safeNext(ok), ok);
  for (const bad of ['', '/admin', 'https://evil.example/admin/', '//evil.example/admin/', '/\\evil.example', '/admin/\\evil', '/admin/../auth/login', '/admin/login', '/admin/login?next=/admin/c/1', '/admin/logout', '/administrator', '/admin/c/1 2', `/admin/${'x'.repeat(400)}`]) assert.equal(safeNext(bad), '', bad);
});

test('login: lasts 30 days and returns to the page that was asked for', async () => {
  const t = await start();
  try {
    const go = await t.get('/admin/c/1?status=human');
    const to = go.headers.get('location');
    assert.equal(to, '/admin/login?next=%2Fadmin%2Fc%2F1%3Fstatus%3Dhuman');
    const form = await (await t.get(to)).text();
    assert.ok(form.includes('name="next" value="/admin/c/1?status=human"'));
    assert.ok(form.includes('/admin/login/facebook?next=%2Fadmin%2Fc%2F1'));
    assert.equal((await t.post('/admin/login', { secret: 'nope', next: '/admin/c/1' })).headers.get('location'), '/admin/login?err=1&next=%2Fadmin%2Fc%2F1');
    const ok = await t.post('/admin/login', { secret: 's3cret', next: '/admin/c/1' });
    assert.equal(ok.headers.get('location'), '/admin/c/1');
    assert.match(ok.headers.get('set-cookie'), /Max-Age=2592000/);
    assert.equal((await t.post('/admin/login', { secret: 's3cret', next: 'https://evil.example/admin/' })).headers.get('location'), '/admin');

    // Facebook login keeps the page too.
    await t.store.requestFbUser({ fbId: '9001', name: 'Бат' }); await t.store.decideUser(1, { approve: true });
    const fb = await t.get('/admin/login/facebook?next=%2Fadmin%2Fc%2F1');
    const state = new URL(fb.headers.get('location')).searchParams.get('state');
    const done = await t.get(`/admin/login/facebook/callback?code=c1&state=${state}`, fb.headers.get('set-cookie').split(';')[0]);
    assert.ok((await done.text()).includes('url=/admin/c/1"'));

    // A link from another site arrives without the Strict cookie: the page opens itself once more.
    const cross = await fetch(`${t.base}/admin/c/1`, { redirect: 'manual', headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(cross.status, 200);
    assert.ok((await cross.text()).includes('url=/admin/c/1"'));
  } finally { t.server.close(); }
});

test('login: old sessions can work but not delete data or change accounts', async () => {
  const t = await start();
  const realNow = Date.now;
  try {
    Date.now = () => realNow() - 5 * 86400_000;
    const old = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    Date.now = realNow;
    assert.equal((await t.get('/admin/c/1', old)).status, 200, 'five days later still logged in');
    let deleted = false;
    t.store.deleteUserData = async () => { deleted = true; return { messages: 1, leads: 1 }; };
    assert.match((await t.post('/admin/c/1/delete', {}, old)).headers.get('location'), /^\/admin\/login\?again=1/);
    assert.match((await t.post('/admin/users', { name: 'X', username: 'xxx', password: 'chipmo2026sales' }, old)).headers.get('location'), /^\/admin\/login\?again=1/);
    assert.ok(!deleted && t.store.users.length === 0);
    assert.ok((await (await t.get('/admin/users', old)).text()).includes('Дахин нэвтрэх'));
    const fresh = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    assert.match((await t.post('/admin/c/1/delete', {}, fresh)).headers.get('location'), /ok=/);
    assert.ok(deleted);
    Date.now = () => realNow() + 31 * 86400_000;
    assert.match((await t.get('/admin/c/1', fresh)).headers.get('location'), /^\/admin\/login/, 'over after 30 days');
  } finally { Date.now = realNow; t.server.close(); }
});

test('chat: shows the time left to answer, and explains when it is over', async () => {
  const now = Date.now();
  assert.equal(replyWindowLeft(null), 0);
  assert.equal(replyWindowLeft(new Date(now - 25 * 3600_000), now), 0);
  assert.equal(replyWindowLeft(new Date(now - 21 * 3600_000), now), 3 * 3600_000);
  const t = await start();
  try {
    const sess = (await t.post('/admin/login', { secret: 's3cret' })).headers.get('set-cookie').split(';')[0];
    t.store.lastUserMessageAt = async () => new Date(Date.now() - 21.5 * 3600_000);
    let html = await (await t.get('/admin/c/1', sess)).text();
    assert.match(html, /class="window soon">Хариулах хугацаа: 2 цаг (29|30) мин үлдлээ/);
    assert.ok(html.includes('name="text"'));
    t.store.lastUserMessageAt = async () => new Date(Date.now() - 30 * 3600_000);
    html = await (await t.get('/admin/c/1', sess)).text();
    assert.ok(html.includes('Хариулах хугацаа дууссан') && !html.includes('name="text"') && html.includes('href="tel:9911"'));
    const r = await t.post('/admin/c/1/reply', { text: 'Сайн уу' }, sess);
    assert.match(decodeURIComponent(r.headers.get('location')), /err=Харилцагч сүүлийн 24 цагт/);
    assert.ok(!t.calls.some((c) => c[0] === 'send'));
  } finally { t.server.close(); }
});
