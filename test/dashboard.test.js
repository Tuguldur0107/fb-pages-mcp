// The dashboard with the made-up data of scripts/preview: remembered devices, bulk approval, questions.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import express from 'express';
import { createAdminRouter } from '../src/admin.js';
import { layout } from '../src/admin/ui.js';
import { createBotActions } from '../src/bot/actions.js';
import { createSettings } from '../src/bot/settings.js';
import { criticWarns } from '../src/agency/drafts.js';
import { sampleDeps } from '../scripts/preview/sample.js';

const DAY = 86_400_000;
async function start() {
  const s = sampleDeps();
  const app = express();
  app.use(createAdminRouter({ ...s.deps, actions: createBotActions({ store: s.deps.store, messenger: s.deps.messenger, pauseHours: 24 }), settings: createSettings({ store: s.deps.store, env: {} }) }));
  const server = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, cookie, headers = {}) => fetch(base + p, { redirect: 'manual', headers: { ...(cookie ? { cookie } : {}), ...headers } });
  const post = (p, body, cookie) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body).toString() });
  const login = async () => (await post('/admin/login', { secret: 'sample-only' })).headers.get('set-cookie').split(';')[0];
  const to = (r) => decodeURIComponent(r.headers.get('location').replace(/\+/g, ' '));
  return { ...s, server, get, post, login, to, store: s.deps.store };
}
const at = (now, fn) => { const real = Date.now; Date.now = () => now; return Promise.resolve(fn()).finally(() => { Date.now = real; }); };

test('a device in use is remembered: renewed once a day, 180 days at most', async () => {
  const t = await start();
  try {
    const t0 = Date.now();
    const first = await t.login();
    assert.equal((await t.get('/admin/menu', first)).headers.get('set-cookie'), null, 'no new cookie on the same day');
    let cookie = first;
    for (let d = 20; d <= 160; d += 20) {
      await at(t0 + d * DAY, async () => {
        const r = await t.get('/admin/menu', cookie);
        assert.equal(r.status, 200, `still logged in on day ${d}`);
        assert.match(r.headers.get('set-cookie'), d <= 150 ? /Max-Age=2592000/ : /Max-Age=17280\d\d/, 'a new 30 days, or what is left of the 180');
        cookie = r.headers.get('set-cookie').split(';')[0];
      });
    }
    await at(t0 + 30 * DAY + 1000, async () => assert.match(t.to(await t.get('/admin/menu', first)), /^\/admin\/login/, 'the unused cookie ran out after 30 days'));
    await at(t0 + 179 * DAY, async () => assert.equal((await t.get('/admin/menu', cookie)).status, 200));
    await at(t0 + 181 * DAY, async () => assert.match(t.to(await t.get('/admin/menu', cookie)), /^\/admin\/login/));
    // renewing does not count as a new login for deleting data
    await at(t0 + 20 * DAY, async () => assert.match(t.to(await t.post('/admin/c/28/delete', {}, cookie)), /again=1/));
  } finally { t.server.close(); }
});

test('cookies made before the login time was added stay valid after the deploy', async () => {
  const t = await start();
  try {
    const p = `${Date.now() + 29 * DAY}.0`;
    const sig = crypto.createHmac('sha256', 'k'.repeat(32)).update(`admin:${p}:sample-only`).digest('base64url');
    const r = await t.get('/admin/menu', `admin_session=${p}.${sig}`);
    assert.equal(r.status, 200);
    assert.equal((await t.get('/admin/menu', `admin_session=${p.replace('.0', '.1')}.${sig}`)).status, 303, 'another user needs another signature');
    const [exp, , uid, s2] = (await t.login()).split('=')[1].split('.');
    assert.equal((await t.get('/admin/menu', `admin_session=${exp}.${Date.now() + DAY}.${uid}.${s2}`)).status, 303, 'the login time is signed');
  } finally { t.server.close(); }
});

test('bulk approval: only posts with a time ahead, each through the single-approval checks', async () => {
  const t = await start();
  try {
    const c = await t.login();
    const html = await (await t.get('/admin/approvals', c)).text();
    assert.deepEqual([...html.matchAll(/name="ids" value="(\d+)"( data-warn)?/g)].map((m) => [m[1], !!m[2]]), [['31', false], ['32', true], ['33', false]], 'no time or a past time cannot be picked; the warning is marked');
    assert.ok(html.includes('Цаггүй тул тусад нь батална') && html.includes('Цаг нь өнгөрсөн тул тусад нь батална'));
    assert.ok(html.includes('note warn'), 'the warning stands out');

    for (const body of [[['ids', '31']], [['decision', 'approve'], ['ids', '31']], [['decision', 'approve-many']]]) assert.match(t.to(await t.post('/admin/approvals/bulk', body, c)), /err=/);
    assert.ok(!t.calls.some((x) => x[0] === 'approve'), 'nothing without the button and a choice');

    const before = t.rows.find((d) => d.id === 33).schedule_at.getTime();
    const r = t.to(await t.post('/admin/approvals/bulk', [['decision', 'approve-many'], ['ids', '31'], ['ids', '33'], ['ids', '33'], ['ids', '34'], ['ids', '35'], ['ids', '36'], ['ids', '999'], ['caption_31', 'Засварласан текст']], c));
    assert.match(r, /2 пост товлогдлоо: #31 .*, #33 /);
    assert.match(r, /4 пост үлдлээ\. #34: цаггүй/);
    const done = t.calls.filter((x) => x[0] === 'approve');
    assert.deepEqual(done.map((x) => [x[1], x[2].caption, !!x[2].scheduleAt]), [[31, 'Засварласан текст', true], [33, 'Оны эцсийн хаалтаа 4 алхмаар хөнгөлөөрэй.', true]]);
    assert.equal(done[1][2].scheduleAt.getTime(), before, 'the shown time is kept');
    assert.equal(t.rows.find((d) => d.id === 34).status, 'pending', 'a post without a time is never published by a bulk press');
    assert.match(t.to(await t.post('/admin/approvals/bulk', [['decision', 'approve-many'], ['ids', '32'], ['at_32', '']], c)), /цаггүй/, 'a time cleared on the page');
    assert.equal(t.calls.filter((x) => x[0] === 'audit' && x[1] === 'draft_approve').length, 2, 'each one is in the audit log');
  } finally { t.server.close(); }
});

test('bulk approval is the owner\'s', async () => {
  const t = await start();
  try {
    t.store.getUser = async () => ({ id: 1, name: 'Ажилтан', role: 'staff', active: true });
    const p = `${Date.now() + DAY}.${Date.now()}.1`;
    const c = `admin_session=${p}.${crypto.createHmac('sha256', 'k'.repeat(32)).update(`admin:${p}`).digest('base64url')}`;
    assert.equal((await t.get('/admin/questions', c)).status, 200);
    assert.equal((await t.post('/admin/approvals/bulk', [['decision', 'approve-many'], ['ids', '31']], c)).status, 403);
  } finally { t.server.close(); }
});

test('criticWarns finds notes that ask for a look', () => {
  assert.ok(criticWarns({ notes: 'АНХААР: тоог хараарай' }) && criticWarns({ notes: 'дууг сонсож шалгаагүй' }));
  assert.ok(!criticWarns({ notes: 'Баримт таарна' }) && !criticWarns(null));
});

test('questions: open the chat at that moment, mark resolved, undo; the knowledge draft follows', async () => {
  const t = await start();
  try {
    const c = await t.login();
    const list = await (await t.get('/admin/questions', c)).text();
    assert.ok(list.includes('href="/admin/c/28?q=2"') && list.includes('action="/admin/questions/2/resolve"'));
    const chat = await (await t.get('/admin/c/28?q=2', c)).text();
    assert.ok(/class="qbar"[\s\S]*Шошго чинь уншигдахгүй байна/.test(chat));
    assert.equal(chat.match(/class="msg user hit"/g).length, 1, 'the message it came from is marked');
    assert.ok(!(await (await t.get('/admin/c/33?q=2', c)).text()).includes('class="qbar"'), 'a question of another chat is not shown');

    const ops = t.deps.agency.ops;
    assert.match(t.to(await t.post('/admin/questions/4/resolve', {}, c)), /undo=4&ok=/);
    assert.ok(!(await ops.listSuggestions({ agent: 'kb' })).length, 'nobody waits on that answer: the draft is closed');
    assert.ok((await ops.listSuggestions({ agent: 'sales' })).length, 'other drafts stay');
    assert.ok(!(await (await t.get('/admin/questions', c)).text()).includes('Лизингээр'));
    assert.ok((await (await t.get('/admin/questions?resolved=1', c)).text()).includes('action="/admin/questions/4/reopen"'), 'still to be found');
    assert.match(t.to(await t.post('/admin/questions/4/resolve', {}, c)), /err=/);
    assert.match(t.to(await t.post('/admin/questions/4/reopen', {}, c)), /ok=/);
    assert.ok((await (await t.get('/admin/questions', c)).text()).includes('Лизингээр'));
  } finally { t.server.close(); }
});

test('a knowledge draft marked done resolves the questions that asked for it', async () => {
  const t = await start();
  try {
    const c = await t.login();
    await t.post('/admin/office/suggestions/2', { status: 'done' }, c);
    assert.ok((await t.store.getEvent(4)).resolved_at);
    assert.ok(!(await t.store.getEvent(1)).resolved_at);
  } finally { t.server.close(); }
});

test('bulk form in the browser: nothing picked sends nothing, a warned post asks first, edits go along', () => {
  const js = layout('x', '').match(/<script>([\s\S]*?)<\/script>/)[1];
  const on = {}; let asked = 0; let answer = false; let picked = []; const added = [];
  const edited = { value: 'Шинэ', defaultValue: 'Хуучин' }; const same = { value: 'x', defaultValue: 'x' };
  const document = { documentElement: { dataset: {} }, addEventListener: (k, fn) => { (on[k] ??= []).push(fn); }, createElement: () => ({ dataset: {} }), querySelectorAll: (q) => (q.includes(':checked') ? picked : []), querySelector: (q) => (q.includes('/admin/approvals/31') ? { elements: { caption: edited, schedule_at: same } } : null) };
  vm.runInNewContext(js, { document, localStorage: { getItem: () => null }, setTimeout: () => {}, confirm: () => { asked++; return answer; } });
  on.DOMContentLoaded.forEach((f) => f());
  const press = () => { const e = { defaultPrevented: false, submitter: { value: 'approve-many' }, target: { id: 'bulk', elements: {}, querySelectorAll: () => [], appendChild: (x) => added.push(x) }, preventDefault() { this.defaultPrevented = true; } }; on.submit.forEach((f) => f(e)); return !e.defaultPrevented; };
  assert.equal(press(), false, 'nothing picked');
  picked = [{ value: '31', hasAttribute: () => true }];
  assert.equal(press(), false); assert.equal(asked, 1);
  answer = true;
  assert.equal(press(), true);
  assert.deepEqual(added.map((x) => [x.name, x.value]), [['caption_31', 'Шинэ']]);
});
