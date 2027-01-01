// The office scene: what it shows, to whom, and that decisions go through the approval checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createAdminRouter } from '../src/admin.js';
import { createBotActions } from '../src/bot/actions.js';
import { createSettings } from '../src/bot/settings.js';
import { buildOffice, poseOf } from '../src/agency/office-data.js';
import { AGENTS } from '../src/agency/office.js';
import { scene, postSheet, agentSheet, waitSheet, slides, storySheet, approveLabel } from '../src/admin/office/office-scene.js';
import { sampleDeps } from '../scripts/preview/sample.js';

const H = 3600_000;
const build = (s, o = {}) => buildOffice({ ...s.deps, owner: true, spentToday: async () => 2, ...o });

async function start(change = () => {}) {
  const s = sampleDeps();
  change(s);
  const app = express();
  app.use(createAdminRouter({ ...s.deps, actions: createBotActions({ store: s.deps.store, messenger: s.deps.messenger, pauseHours: 24 }), settings: createSettings({ store: s.deps.store, env: {} }) }));
  const server = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = (uid) => { const p = `${Date.now() + 8 * H}.${Date.now()}.${uid}`; return `admin_session=${p}.${crypto.createHmac('sha256', 'k'.repeat(32)).update(`admin:${p}${uid ? '' : ':sample-only'}`).digest('base64url')}`; };
  const get = (p, uid = 0) => fetch(base + p, { redirect: 'manual', headers: { cookie: cookie(uid) } });
  const post = (p, body, uid = 0) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: base, cookie: cookie(uid) }, body: new URLSearchParams(body).toString() });
  return { ...s, server, base, get, post };
}

test('poses come from the real status', () => {
  const now = Date.now(); const row = (status, age) => ({ status, updated_at: new Date(now - age) });
  assert.equal(poseOf(row('working', 5 * 60_000), { now }).pose, 'work');
  assert.equal(poseOf(row('working', 5 * H), { now }).pose, 'rest', 'an old "working" is not shown as typing');
  assert.equal(poseOf(row('done', H), { now }).pose, 'done');
  assert.equal(poseOf(row('waiting', H), { now }).pose, 'rest');
  assert.deepEqual(poseOf(row('done', 9 * 24 * H), { now }), { pose: 'rest', word: '9 хоног ажилгүй' });
  assert.deepEqual(poseOf(null, { now }), { pose: 'rest', word: 'Ажил хүлээж байна' });
  const study = (status, age) => ({ status, created_at: new Date(now - age), finished_at: status === 'working' ? null : new Date(now - age) });
  assert.equal(poseOf(null, { now, study: study('working', 60_000) }).word, 'Судалж байна');
  assert.equal(poseOf(null, { now, study: study('working', H) }).pose, 'rest', 'a study that never finished is not shown as running');
  assert.deepEqual(poseOf(row('done', 9 * 24 * H), { now, study: study('done', 2 * H) }), { pose: 'study', word: '2 цаг өмнө судалсан' });
  assert.equal(poseOf(row('done', H), { now, study: study('done', 2 * H) }).pose, 'done', 'work after the study counts more');
  assert.equal(poseOf(null, { now, idea: true, study: study('done', H) }).pose, 'idea');
  assert.equal(poseOf(row('working', 1), { now, idea: true }).pose, 'work');
  assert.equal(poseOf(row('working', 1), { needs: 2, now }).pose, 'hand', 'a decision for the viewer comes first');
});

test('office data: posts, wall, waiting customers, results', async () => {
  const s = sampleDeps();
  const d = await build(s);
  assert.equal(d.agents.length, AGENTS.length);
  assert.deepEqual(d.posts.map((p) => p.id), [35, 31, 32, 33, 34], 'nearest first, no time last');
  assert.deepEqual(d.posts.filter((p) => p.warn).map((p) => p.id), [32]);
  assert.equal(d.pending, 5);
  assert.equal(d.wall.length, 7);
  assert.deepEqual(d.wall.flatMap((w) => w.items.map((i) => i.title)), ['Тооллого дууслаа.', 'Business Suite-ээс товлосон пост'], 'posts scheduled elsewhere on Facebook are on the wall too');
  assert.deepEqual(d.waiting.map((w) => w.id), [28, 33, 22], 'the shortest Messenger window first, a closed one last');
  assert.equal(d.waiting.at(-1).left, '');
  assert.equal(d.budget, 60);
  assert.deepEqual(d.results.items.map((r) => [r.value, r.id]), [[630, 37], [390, undefined], [240, undefined]]);
  await s.deps.store.resolveEvent(2);
  assert.deepEqual((await build(s)).waiting.map((w) => w.id), [33, 22], 'marked resolved on the questions page: no longer waits here');

  const staff = await build(s, { owner: false });
  assert.deepEqual(staff.posts, []);
  assert.ok(!JSON.stringify(staff).includes('Тооллого дууслаа') && !JSON.stringify(staff).includes('data:image'), 'staff get no post text or picture');
  assert.equal(staff.agents.find((a) => a.key === 'manager').pose, 'rest');
});

test('a source that fails leaves the rest of the office standing', async () => {
  const s = sampleDeps();
  s.deps.agency.scheduled = async () => { throw new Error('Meta is down'); };
  s.deps.store.handoffAnswers = async () => { throw new Error('db'); };
  const log = console.error; console.error = () => {};
  try {
    const d = await build(s);
    assert.deepEqual(d.failed.sort(), ['scheduled', 'waiting']);
    assert.ok(scene(d).includes('7 хоногийн хана'));
  } finally { console.error = log; }
});

test('everything from the data is escaped', async () => {
  const s = sampleDeps(); const bad = '"><img src=x onerror=alert(1)>';
  for (const r of s.rows) { r.caption = bad; r.critic = { score: bad, notes: bad }; }
  const d = await build(s);
  for (const a of d.agents) { a.line = bad; a.note = bad; a.word = bad; }
  for (const w of d.waiting) { w.name = bad; w.text = bad; w.left = bad; }
  for (const k of ['sales', 'kb']) d.proposals[k] = [{ id: 1, title: bad, body: bad, lead: true }];
  d.questions = [bad]; d.results.items[0].title = bad;
  const all = [scene(d), postSheet(d, 0, '2027-01-01T10:00'), agentSheet(d, 'kb'), agentSheet(d, 'sales'), waitSheet(d, 28), ...slides(d).map((_, i, list) => storySheet(list, i))].join('');
  assert.ok(!all.includes('<img src=x'));
  s.rows[0].image_urls = ['javascript:alert(1)'];
  assert.deepEqual((await build(s)).posts.find((p) => p.id === 31).images, []);
});

test('the approve button says what it will do', () => {
  const now = '2027-01-01T19:00';
  assert.deepEqual(approveLabel('2027-01-04T18:00', now), { text: 'Даваа 1/4, 18:00-д товлох', ok: true });
  assert.equal(approveLabel('', now).now, true);
  assert.equal(approveLabel('2027-01-01T19:05', now).ok, false);
});

test('pages: owner sees the scene, staff no posts, assets and the list view work', async () => {
  const t = await start((s) => { s.deps.agency.thumb = async (u) => Buffer.from(`small ${u}`); s.rows[0].image_urls = ['https://x.example/a.png']; s.rows[0].caption = '</script><b>'; });
  try {
    const html = await (await t.get('/admin/office')).text();
    assert.ok(html.includes('data-a="agent" data-v="manager"') && html.includes('/admin/assets/office.js'));
    assert.equal(html.match(/<\/script><b>/), null, 'data cannot end the script block');
    assert.equal(JSON.parse(html.match(/id="of-data">([\s\S]*?)<\/script>/)[1]).posts.length, 5);
    assert.ok((await (await t.get('/admin/office?view=list')).text()).includes('Сүүлийн өөрчлөлтүүд'));
    for (const [f, type] of [['office.js', /javascript/], ['office-scene.js', /javascript/], ['office.css', /css/]]) { const r = await t.get(`/admin/assets/${f}`); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), type); }
    assert.equal((await t.get('/admin/assets/..%2Fui.js')).status, 404);
    assert.equal((await t.get('/admin/assets/constructor')).status, 404);
    assert.equal((await fetch(`${t.base}/admin/office/data`, { redirect: 'manual' })).status, 303, 'login needed');
    assert.equal((await (await t.get('/admin/office/data', 1)).json()).posts.length, 0);
    const pic = await t.get('/admin/office/thumb/31');
    assert.equal(await pic.text(), 'small https://x.example/a.png');
    assert.match(pic.headers.get('cache-control'), /^private/);
    assert.equal((await t.get('/admin/office/thumb/31', 1)).status, 403);
    assert.equal((await t.get('/admin/office/thumb/999')).status, 404);
    assert.equal((await t.get('/admin/office/critic')).status, 200);
  } finally { t.server.close(); }
});

test('decisions: same checks, JSON answers, staff cannot', async () => {
  const t = await start();
  try {
    assert.equal((await t.post('/admin/approvals/31', { decision: 'approve', caption: 'x', schedule_at: '' }, 1)).status, 403);
    const late = await (await t.post('/admin/approvals/31', { decision: 'approve', caption: 'x', schedule_at: '2020-01-01T10:00' })).json();
    assert.equal(late.ok, false);
    assert.equal((await (await t.post('/admin/approvals/31', { caption: 'x' })).json()).ok, false, 'no button, no decision');
    assert.ok(!t.calls.some((c) => c[0] === 'approve'));
    const at = new Date(Date.now() + 8 * H + 48 * H).toISOString().slice(0, 16);
    const ok = await (await t.post('/admin/approvals/31', { decision: 'approve', caption: 'Шинэ текст', schedule_at: at })).json();
    assert.equal(ok.ok, true);
    assert.match(ok.message, /^#31 пост .*хуваарьт орлоо/);
    assert.equal((await (await t.post('/admin/approvals/31', { decision: 'approve', caption: 'x', schedule_at: at })).json()).ok, false, 'decided once');
    assert.equal((await (await t.post('/admin/approvals/33', { decision: 'reject', note: 'Зураг таарахгүй' })).json()).ok, true);
    assert.deepEqual(t.calls.filter((c) => c[0] !== 'audit').map((c) => [c[0], c[1]]), [['approve', 31], ['reject', 33]]);
    assert.equal((await (await t.post('/admin/office/suggestions/1', { status: 'done' }, 1)).json()).ok, true);
  } finally { t.server.close(); }
});

test('chat routes: the owner talks, sees the work and can call it off; staff cannot', async () => {
  const s = await start();
  try {
    const first = await (await s.get('/admin/office/video/chat')).json();
    assert.deepEqual(first.messages.map((m) => m.role), ['owner', 'agent', 'agent']);
    assert.equal((await s.deps.agency.chatStore.unseen()).video, undefined, 'opening the chat marks it read');
    const r = await (await s.post('/admin/office/video/chat', { text: 'Chipmo-д шинэ reel хий' })).json();
    assert.ok(r.ok && r.messages.at(-1).text.startsWith('За') && r.tasks[0].kind === 'reel');
    assert.ok(s.calls.some((c) => c[0] === 'audit' && c[1] === 'agent_task'));
    assert.equal((await (await s.post('/admin/office/tasks/1/cancel', { go: 1 })).json()).ok, true);
    assert.equal((await (await s.post('/admin/office/tasks/1/cancel', { go: 1 })).json()).ok, false);
    assert.equal((await s.get('/admin/office/nobody/chat')).status, 404);
    for (const x of [await s.get('/admin/office/video/chat', 1), await s.post('/admin/office/video/chat', { text: 'x' }, 1), await s.post('/admin/office/tasks/1/cancel', { go: 1 }, 1)]) assert.equal(x.status, 403);
  } finally { s.server.close(); }
});
