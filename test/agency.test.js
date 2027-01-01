import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { renderPoster, posterProblems, SIZES } from '../src/agency/poster.js';
import { draftProblems, createApprovals } from '../src/agency/drafts.js';
import { playbook } from '../src/agency/playbook.js';
import { AGENTS, settleManager } from '../src/agency/office.js';
import { createAdminRouter } from '../src/admin.js';
import { createBotActions } from '../src/bot/actions.js';
import { createSettings } from '../src/bot/settings.js';
import { hashPassword } from '../src/admin/auth.js';

const pngSize = (buf) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];
const goodCritic = { score: 8, people_mongolian: true, brand_ok: true, facts_checked: true, notes: 'ok' };

test('render_poster: every template and size gives a PNG of the right size, Mongolian text included', async () => {
  const cases = [
    { brand: 'chipmo', template: 'hero', size: '4:5', headline: 'Тооллогоо 2 өдрөөс 2 цаг болго', subhead: 'Үйлчилгээ', cta: 'Үнийн санал авах', badge: 'Шинэ' },
    { brand: 'chipmo', template: 'offer', size: '1:1', headline: 'Үндсэн хөрөнгийн тооллого', bullets: ['Өрөө өрөөгөөр', 'ERP-тэй холбогдоно'], cta: 'Демо' },
    { brand: 'entry', template: 'tips', size: '9:16', headline: 'НӨАТ-ын 3 зөвлөгөө', bullets: ['Нэг', 'Хоёр', 'Гурав'] },
  ];
  for (const c of cases) {
    const png = await renderPoster(c);
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.deepEqual(pngSize(png), SIZES[c.size], `${c.template} ${c.size}`);
  }
  // A background photo is drawn under the text: use a rendered poster as the "photo".
  const photo = await renderPoster(cases[2]);
  const withPhoto = await renderPoster({ ...cases[0], image: photo });
  assert.deepEqual(pngSize(withPhoto), SIZES['4:5']);
  // A product photo on the offer template is kept whole (contain) by default; cover is still available.
  const fs = await import('node:fs');
  const r6 = fs.readFileSync(new URL('../assets/products/r6.png', import.meta.url));
  for (const imageFit of ['contain', 'cover']) {
    assert.deepEqual(pngSize(await renderPoster({ ...cases[1], size: '9:16', image: r6, imageFit })), SIZES['9:16']);
  }
  assert.ok(posterProblems({ headline: 'A', imageFit: 'stretch' }).some((p) => p.includes('image_fit')));
  // Very long copy still fits (it shrinks, then is cut with an ellipsis), it never throws.
  await renderPoster({ brand: 'chipmo', headline: 'Маш урт гарчиг '.repeat(7).trim().slice(0, 120) });
});

test('poster input and draft checks', async () => {
  assert.deepEqual(posterProblems({ headline: 'A' }), []);
  assert.ok(posterProblems({ headline: '' }).length);
  assert.ok(posterProblems({ headline: 'A', template: 'tips', bullets: ['x'] }).some((p) => p.includes('tips')));
  await assert.rejects(renderPoster({ brand: 'nope', headline: 'A' }), /Unknown brand/);

  const base = { pageId: 'P1', caption: 'Сайн уу', imageUrls: ['https://x.example/a.png'] };
  assert.deepEqual(draftProblems({ ...base, critic: goodCritic }), []);
  assert.ok(draftProblems(base).some((p) => p.includes('critic review is required')));
  assert.ok(draftProblems({ ...base, critic: { ...goodCritic, score: 6 } }).some((p) => p.includes('at least 7')));
  assert.ok(draftProblems({ ...base, critic: { ...goodCritic, people_mongolian: false } }).some((p) => p.includes('Mongolian')));
  assert.ok(draftProblems({ ...base, imageUrls: ['http://x/a.png'], critic: goodCritic }).some((p) => p.includes('https')));

  const pb = playbook('chipmo');
  assert.ok(pb.includes('Шүүмжлэгч') && pb.includes('people_mongolian') && pb.includes('submit_for_approval'));
  assert.ok(pb.includes('8808 1938'));
  assert.ok(!pb.includes('Entry Accounting'), 'one brand only');
});

function memDrafts() {
  const rows = [];
  return {
    rows,
    async create(d) { const r = { id: rows.length + 1, page_id: d.pageId, brand: d.brand, caption: d.caption, image_urls: d.imageUrls, video_url: d.videoUrl || null, schedule_at: d.scheduleAt || null, idea: d.idea || null, critic: d.critic, status: 'pending', created_at: new Date() }; rows.push(r); return r; },
    async get(id) { return rows.find((r) => r.id === id) || null; },
    async list({ status }) { return rows.filter((r) => !status || r.status === status); },
    async countPending() { return rows.filter((r) => r.status === 'pending').length; },
    async claim(id, { caption, scheduleAt, by }) { const r = rows.find((x) => x.id === id && x.status === 'pending'); if (!r) return null; Object.assign(r, { status: 'publishing', caption, schedule_at: scheduleAt, decided_by: by, decided_at: new Date() }); return { ...r }; },
    async finish(id, v) { Object.assign(rows.find((x) => x.id === id), v); },
    async reject(id, { by, note }) { const r = rows.find((x) => x.id === id && x.status === 'pending'); if (!r) return false; Object.assign(r, { status: 'rejected', decided_by: by, note }); return true; },
  };
}

test('approvals: only a reviewed draft enters the queue; approve publishes once; failures are kept', async () => {
  const drafts = memDrafts();
  const published = [];
  const sent = [];
  let fail = false;
  const ap = createApprovals({
    drafts,
    publish: async (pageId, p) => { if (fail) throw new Error('Meta said no'); published.push([pageId, p]); return { post_id: `${pageId}_1` }; },
    checkWindow: (d) => { if (d.getTime() < Date.now() + 600_000) throw new Error('at least 10 minutes'); },
    notify: { async send(t, extra) { sent.push(t, extra); } },
    adminUrl: 'https://dash.example',
  });
  await assert.rejects(ap.submit({ pageId: '103941191433888', caption: 'x' }), /critic review is required/);
  assert.equal(drafts.rows.length, 0);
  const d = await ap.submit({ pageId: '103941191433888', caption: 'Тооллого', imageUrls: ['https://x.example/a.png'], critic: goodCritic });
  assert.equal(d.brand, 'chipmo');
  assert.match(sent[0], /#1 \(Chipmo\)/);
  assert.deepEqual(sent[1], { photo: 'https://x.example/a.png', button: { text: 'Постыг нээх', url: 'https://dash.example/admin/approvals?post=1' } }, 'the alert shows the poster and opens this post');
  assert.equal(published.length, 0, 'submitting never publishes');

  await assert.rejects(ap.approve(1, { caption: 'x', scheduleAt: new Date(Date.now() + 60_000), by: 'Эзэмшигч' }), /10 minutes/);
  assert.equal(drafts.rows[0].status, 'pending', 'a bad time leaves it pending');
  const when = new Date(Date.now() + 3600_000);
  await ap.approve(1, { caption: 'Засварласан', scheduleAt: when, by: 'Эзэмшигч' });
  assert.deepEqual(published, [['103941191433888', { message: 'Засварласан', imageUrls: ['https://x.example/a.png'], videoUrl: null, scheduledAt: when }]]);
  assert.equal(drafts.rows[0].status, 'published');
  await assert.rejects(ap.approve(1, { caption: 'x', scheduleAt: null, by: 'Эзэмшигч' }), /аль хэдийн/);
  assert.equal(published.length, 1, 'a second click does not publish twice');

  await ap.submit({ pageId: 'P9', caption: 'B', critic: goodCritic });
  fail = true;
  await assert.rejects(ap.approve(2, { caption: 'B', scheduleAt: null, by: 'x' }), /Meta said no/);
  assert.equal(drafts.rows[1].status, 'failed');
  assert.equal(drafts.rows[1].error, 'Meta said no');

  await ap.submit({ pageId: 'P9', caption: 'C', critic: goodCritic });
  await ap.reject(3, { by: 'Эзэмшигч', note: 'Өнгө нь буруу' });
  assert.equal(drafts.rows[2].note, 'Өнгө нь буруу');
  await assert.rejects(ap.reject(3, { by: 'x', note: '' }), /аль хэдийн/);
});

async function startAdmin() {
  const drafts = memDrafts();
  const ops = {
    items: [{ id: 1, agent: 'sales', kind: 'follow_up', ref: 'lead:7', title: 'Бат <b>, шинэ, 2 хоног', body: 'Ноорог:\nСайн байна уу?', status: 'pending', created_at: new Date() }],
    decided: [],
    async listSuggestions({ agent }) { return this.items.filter((x) => x.agent === agent && x.status === 'pending'); },
    async countSuggestions() { return this.items.filter((x) => x.status === 'pending').length; },
    async decide(id, v) { const x = this.items.find((i) => i.id === id && i.status === 'pending'); if (!x) return false; x.status = v.status; this.decided.push([id, v]); return true; },
    async latestReports({ agent }) { return agent === 'analyst' ? [{ text: 'Шилдэг пост: тооллого', created_at: new Date() }] : []; },
  };
  const runs = [];
  const runOps = { sales: async () => { runs.push('sales'); }, analyst: async () => {}, kb: async () => {}, manager: async () => {} };
  const approveCalls = [];
  const office = {
    rows: [{ agent: 'critic', status: 'working', task: 'Постер #1-г шалгаж байна <b>', note: null, progress: 60, draft_id: 1, updated_at: new Date() }],
    async list() { return this.rows; },
    logs: [
      { agent: 'critic', status: 'done', task: 'Постер #1 тэнцсэн <i>', note: '8/10', draft_id: 1, created_at: new Date() },
      { agent: 'critic', status: 'working', task: 'Постер #1-г шалгаж байна', note: null, draft_id: null, created_at: new Date() },
      { agent: 'composer', status: 'done', task: 'Постер #1 эвлүүлсэн', note: null, draft_id: null, created_at: new Date() },
    ],
    async log(limit, agent = null) { return this.logs.filter((x) => !agent || x.agent === agent).slice(0, limit); },
    async doneCounts() { return { critic: { week: 3, month: 5, last_done_at: new Date() } }; },
  };
  const approvals = {
    async approve(id, v) { approveCalls.push(['approve', id, v]); return drafts.claim(id, v); },
    async reject(id, v) { approveCalls.push(['reject', id, v]); return drafts.reject(id, v); },
  };
  await drafts.create({ pageId: 'P1', brand: 'chipmo', caption: 'Caption <script>', imageUrls: ['https://x.example/a.png'], critic: goodCritic });
  const store = {
    users: [{ id: 1, username: 'bat', name: 'Бат', role: 'staff', active: true, password_hash: hashPassword('pass-word-123') }],
    audits: [],
    async stats() { return { human_conversations: 0 }; },
    async listEvents() { return []; },
    async audit(e) { this.audits.push(e); },
    async getUser(id) { return this.users.find((u) => u.id === id) || null; },
    async getUserForLogin(n) { return this.users.find((u) => u.username === n) || null; },
    async touchLogin() {},
  };
  const app = express();
  app.use(createAdminRouter({
    secret: 's3cret', sessionKey: Buffer.alloc(32, 7), store, messenger: {}, actions: createBotActions({ store, messenger: {}, pauseHours: 24 }),
    settings: createSettings({ store, env: {} }), notify: { async send() {} }, listPages: async () => [{ id: 'P1', name: 'Chipmo' }],
    tzOffsetMinutes: 480, agency: { approvals, drafts, office, ops, runOps },
  }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(body).toString() });
  const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  const login = async (body) => (await post('/admin/login', body)).headers.get('set-cookie').split(';')[0];
  return { server, post, get, login, drafts, approveCalls, store, ops, runs };
}

test('admin: office board and approval queue (owner approves, staff cannot)', async () => {
  const t = await startAdmin();
  try {
    const owner = await t.login({ secret: 's3cret' });
    const office = await (await t.get('/admin/office?view=list', owner)).text();
    for (const a of AGENTS) assert.ok(office.includes(a.name), a.name);
    assert.ok(office.includes('Постер #1-г шалгаж байна &lt;b&gt;'), 'task text is escaped');
    assert.ok(office.includes('width:60%'));
    assert.ok(office.includes('href="/admin/office/critic"'), 'desk links to its history');
    assert.ok(office.includes('7 хоногт 3 ажил дууссан'));

    const critic = await (await t.get('/admin/office/critic', owner)).text();
    assert.ok(critic.includes('Постер #1 тэнцсэн &lt;i&gt;'), 'done step listed, escaped');
    assert.ok(!critic.includes('Постер #1-г шалгаж байна</td>'), 'only finished steps by default');
    assert.ok(!critic.includes('Постер #1 эвлүүлсэн'), 'other agents left out');
    assert.ok(critic.includes('пост #1'));
    const all = await (await t.get('/admin/office/critic?show=all', owner)).text();
    assert.ok(all.includes('Постер #1-г шалгаж байна'), 'all changes on the second tab');
    assert.ok((await (await t.get('/admin/office/nobody', owner)).text()).includes('Ийм агент алга'));

    const q = await (await t.get('/admin/approvals', owner)).text();
    assert.ok(q.includes('Caption &lt;script&gt;') && !q.includes('Caption <script>'));
    assert.ok(q.includes('https://x.example/a.png'));
    assert.ok(q.includes('Critic: 8/10'));

    // 2026-12-22T20:00 in Ulaanbaatar is 12:00 UTC.
    const r = await t.post('/admin/approvals/1', { decision: 'approve', caption: 'Шинэ caption', schedule_at: '2026-12-22T20:00' }, owner);
    assert.match(r.headers.get('location'), /^\/admin\/approvals\?ok=/, 'stays in the queue, ready for the next post');
    const [, id, v] = t.approveCalls[0];
    assert.equal(id, 1);
    assert.equal(v.caption, 'Шинэ caption');
    assert.equal(v.scheduleAt.toISOString(), '2026-12-22T12:00:00.000Z');
    assert.ok(t.store.audits.some((a) => a.action === 'draft_approve'));

    // Meta holds the approved post for later: the queue says "Товлогдсон", not "Нийтэлсэн".
    await t.drafts.finish(1, { status: 'published', result: { post_id: 'P1_1', scheduled: true }, schedule_at: new Date(Date.now() + 86400_000) });
    const sched = await (await t.get('/admin/approvals?status=published', owner)).text();
    assert.ok(sched.includes('Товлогдсон · ') && !sched.includes('>Нийтэлсэн<'));
    await t.drafts.finish(1, { schedule_at: new Date(Date.now() - 60_000) });
    assert.ok((await (await t.get('/admin/approvals?status=published', owner)).text()).includes('>Нийтэлсэн<'), 'past time reads as published');

    const staff = await t.login({ username: 'bat', secret: 'pass-word-123' });
    assert.equal((await t.get('/admin/approvals', staff)).status, 403);
    assert.equal((await t.post('/admin/approvals/1', { decision: 'approve', caption: 'x' }, staff)).status, 403);
    assert.equal((await t.get('/admin/office', staff)).status, 200, 'staff can watch the office');
    assert.equal((await t.get('/admin/office/critic', staff)).status, 200, 'staff can see an agent history');
  } finally { t.server.close(); }
});

// What a browser presses when Enter is hit in a text field: the form's first submit button, or nothing when it is disabled.
const enterPresses = (formHtml) => {
  const first = formHtml.match(/<button(?![^>]*type="button")[^>]*>/)?.[0] || '';
  return / disabled/.test(first) ? null : first;
};

test('approvals: Enter in the reason field decides nothing; only a pressed button does', async () => {
  const t = await startAdmin();
  try {
    const owner = await t.login({ secret: 's3cret' });
    const html = await (await t.get('/admin/approvals', owner)).text();
    const form = html.match(/<form method="post" action="\/admin\/approvals\/1"[\s\S]*?<\/form>/)[0];
    assert.ok(form.includes('name="note"') && form.includes('value="approve"') && form.includes('value="reject"'));
    assert.equal(enterPresses(form), null, 'Enter presses a disabled button, so nothing is sent');

    // Even if a form arrives with no decision, or a strange one, nothing is published or rejected.
    for (const decision of [undefined, '', 'yes']) {
      const r = await t.post('/admin/approvals/1', { ...(decision === undefined ? {} : { decision }), caption: 'x', note: 'Өнгө нь буруу', schedule_at: '' }, owner);
      assert.match(r.headers.get('location'), /^\/admin\/approvals\?err=/);
    }
    assert.deepEqual(t.approveCalls, []);
    assert.equal(t.drafts.rows[0].status, 'pending');

    await t.post('/admin/approvals/1', { decision: 'reject', caption: 'x', note: 'Өнгө нь буруу' }, owner);
    assert.deepEqual(t.approveCalls, [['reject', 1, { by: 'Эзэмшигч', note: 'Өнгө нь буруу' }]]);
  } finally { t.server.close(); }
});

test('approvals: the link in an alert opens that post first, also after it was decided', async () => {
  const t = await startAdmin();
  try {
    const owner = await t.login({ secret: 's3cret' });
    await t.drafts.create({ pageId: 'P1', brand: 'chipmo', caption: 'Хоёр дахь', imageUrls: [], critic: goodCritic });
    let html = await (await t.get('/admin/approvals?post=2', owner)).text();
    assert.ok(html.indexOf('id="draft-2"') > 0 && html.indexOf('id="draft-2"') < html.indexOf('id="draft-1"'));
    assert.equal(html.split('id="draft-2"').length, 2, 'shown once');
    await t.drafts.reject(2, { by: 'x', note: 'үгүй' });
    html = await (await t.get('/admin/approvals?post=2', owner)).text();
    assert.ok(html.includes('id="draft-2"') && !html.includes('action="/admin/approvals/2"'), 'a decided post is shown without buttons');
    assert.equal((await t.get('/admin/approvals?post=99', owner)).status, 200);
    assert.equal((await t.get('/admin/approvals?post=1;x', owner)).status, 200);
  } finally { t.server.close(); }
});

test('postgres: drafts and office tables', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' }, async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.MCP_SECRET ||= 'test-secret';
  process.env.TOKEN_ENC_KEY ||= '0'.repeat(64);
  const { pool, migrate } = await import('../src/db.js');
  const { createDraftStore } = await import('../src/agency/drafts.js');
  const { createOfficeStore } = await import('../src/agency/office.js');
  try {
    await pool.query('DROP TABLE IF EXISTS content_drafts, agency_agents, agency_log, agency_messages, agency_studies, agency_ai_usage, agency_suggestions CASCADE');
    await migrate();
    await migrate();
    const drafts = createDraftStore(pool);
    const d = await drafts.create({ pageId: 'P1', brand: 'chipmo', caption: 'A', imageUrls: ['https://x/a.png'], critic: goodCritic, idea: 'i' });
    assert.deepEqual(d.image_urls, ['https://x/a.png']);
    assert.equal(d.critic.score, 8);
    assert.equal(await drafts.countPending(), 1);
    const when = new Date(Date.now() + 3600_000);
    const [a, b] = await Promise.all([drafts.claim(d.id, { caption: 'B', scheduleAt: when, by: 'o' }), drafts.claim(d.id, { caption: 'B', scheduleAt: when, by: 'o' })]);
    assert.equal([a, b].filter(Boolean).length, 1, 'only one click wins');
    await drafts.finish(d.id, { status: 'published', result: { post_id: 'x' } });
    assert.equal((await drafts.get(d.id)).result.post_id, 'x');
    assert.equal(await drafts.reject(d.id, { by: 'o', note: 'n' }), false);
    assert.equal((await drafts.list({ status: 'published' })).length, 1);
    assert.equal(await drafts.markRemoved('other'), 0);
    assert.equal(await drafts.markRemoved('x'), 1, 'a post deleted on Facebook stops counting as scheduled');
    const gone = await drafts.get(d.id);
    assert.equal(gone.status, 'rejected');
    assert.match(gone.note, /Facebook-ээс устгасан/);
    await drafts.finish(d.id, { status: 'published', result: { post_id: 'x' } });

    const office = createOfficeStore(pool);
    await office.setStatus('critic', { status: 'working', task: 'Шалгаж байна', progress: 40 });
    await office.setStatus('critic', { status: 'done', task: 'Тэнцсэн', progress: 100, draftId: d.id });
    const rows = await office.list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'done');
    assert.equal(rows[0].draft_id, d.id);
    assert.equal((await office.log(10)).length, 2);
    await office.setStatus('composer', { status: 'done', task: 'Эвлүүлсэн' });
    const mine = await office.log(10, 'critic');
    assert.equal(mine.length, 2);
    assert.equal(mine[0].draft_id, d.id, 'log keeps the draft');
    const counts = await office.doneCounts();
    assert.equal(counts.critic.week, 1);
    assert.equal(counts.composer.month, 1);

    const { createTalkStore } = await import('../src/agency/talk.js');
    const { createStudyStore } = await import('../src/agency/study.js');
    const { createOpsStore } = await import('../src/agency/ops.js');
    const { createPgStore } = await import('../src/bot/store.js');
    const talk = createTalkStore(pool);
    await talk.add({ from: 'critic', to: 'composer', text: 'CTA-г томсго', draftId: d.id });
    assert.deepEqual((await talk.list()).map((m) => [m.from_agent, m.to_agent, m.text, m.draft_id]), [['critic', 'composer', 'CTA-г томсго', d.id]]);
    const studies = createStudyStore(pool);
    const sid = await studies.start('kb');
    assert.equal((await studies.list())[0].status, 'working');
    await studies.finish(sid, { status: 'done', topic: 't', finding: 'f', to: 'support', model: 'm' });
    assert.deepEqual((({ status, to_agent, finding }) => ({ status, to_agent, finding }))((await studies.list())[0]), { status: 'done', to_agent: 'support', finding: 'f' });
    const ops = createOpsStore(pool);
    const s1 = await ops.addSuggestion({ agent: 'kb', kind: 'improve', ref: 'improve:kb', title: 'a', body: 'b' });
    assert.equal(await ops.withdraw(s1.id, { by: 'o' }), false, 'only an accepted one can be withdrawn');
    assert.equal(await ops.decide(s1.id, { status: 'done', by: 'o' }), true);
    assert.equal(await ops.withdraw(s1.id, { by: 'o' }), true);
    await pool.query(`INSERT INTO agency_ai_usage (purpose, model, input_tokens, output_tokens) VALUES ('study:kb', 'study-model', 1000, 200)`);
    const use = await createPgStore(pool).usageByModel(new Date(Date.now() - 60_000));
    assert.deepEqual(use.find((u) => u.model === 'study-model'), { model: 'study-model', calls: 1, input_tokens: 1000, output_tokens: 200 }, 'agency calls count in the daily limit');
    assert.ok((await createPgStore(pool).dailyUsage(2)).some((u) => u.model === 'study-model'));
  } finally { await pool.end(); }
});

test('agency_board: desks, done counts, scheduled drafts and data: thumbnails', async () => {
  const { buildBoard } = await import('../src/agency/board.js');
  const { createCanvas } = await import('@napi-rs/canvas');
  const c = createCanvas(1080, 1350); c.getContext('2d').fillRect(0, 0, 10, 10);
  const png = await c.encode('png');
  const office = {
    async list() { return [{ agent: 'critic', status: 'done', task: 'Тэнцсэн', note: null, progress: 100, draft_id: 1, updated_at: new Date() }]; },
    async log() { return [{ agent: 'critic', status: 'done', task: 'Тэнцсэн', created_at: new Date() }]; },
    async doneCounts() { return { critic: { week: 2, month: 4 } }; },
  };
  const later = new Date(Date.now() + 86400_000);
  const drafts = {
    async list() {
      return [
        { id: 1, page_id: 'P1', brand: 'chipmo', status: 'published', result: { scheduled: true }, schedule_at: later, critic: { score: 8 }, caption: 'A', image_urls: ['https://x.example/a.png'] },
        { id: 2, page_id: 'P2', brand: 'entry', status: 'pending', schedule_at: null, critic: { score: 9 }, caption: 'B', image_urls: ['https://x.example/bad.png'] },
      ];
    },
    async countPending() { return 1; },
  };
  const readImage = async (u) => { if (u.endsWith('bad.png')) throw new Error('404'); return png; };
  const b = await buildBoard({ office, drafts, readImage, pageName: (id) => (id === 'P1' ? 'Chipmo' : null) });
  assert.equal(b.agents.length, AGENTS.length);
  const critic = b.agents.find((a) => a.key === 'critic');
  assert.equal(critic.status, 'done');
  assert.equal(critic.done_7d, 2);
  assert.equal(b.agents.find((a) => a.key === 'support').status, 'working');
  assert.equal(b.pending_approvals, 1);
  assert.equal(b.drafts[0].status, 'scheduled');
  assert.equal(b.drafts[0].page, 'Chipmo');
  assert.match(b.drafts[0].thumb, /^data:image\/jpeg;base64,/);
  assert.ok(b.drafts[0].thumb.length < 60_000, 'thumbnail stays small');
  assert.equal(b.drafts[1].thumb, null, 'unreadable image gives no thumbnail');
  assert.equal(b.drafts[1].page, 'entry');
  assert.equal(b.log[0].name, 'Critic');
});

test('reels: a reel draft needs the voice check and publishes its video', async () => {
  const drafts = memDrafts();
  const published = [];
  const ap = createApprovals({ drafts, publish: async (pageId, p) => { published.push(p); return { type: 'reel', scheduled: !!p.scheduledAt }; }, checkWindow: () => {} });
  const reel = { pageId: '103941191433888', caption: 'Reel', videoUrl: 'https://x.example/r.mp4' };
  await assert.rejects(ap.submit({ ...reel, critic: goodCritic }), /voice_ok/);
  await assert.rejects(ap.submit({ ...reel, imageUrls: ['https://x.example/a.png'], critic: { ...goodCritic, voice_ok: true } }), /not both/);
  await assert.rejects(ap.submit({ ...reel, videoUrl: 'http://x.example/r.mp4', critic: { ...goodCritic, voice_ok: true } }), /https/);
  const d = await ap.submit({ ...reel, critic: { ...goodCritic, voice_ok: true } });
  assert.equal(d.video_url, 'https://x.example/r.mp4');
  await ap.approve(d.id, { caption: 'Reel', scheduleAt: null, by: 'o' });
  assert.equal(published[0].videoUrl, 'https://x.example/r.mp4');
  assert.deepEqual(published[0].imageUrls, []);
});

test('reels: Mongolian subtitles render; bad timing is caught', async () => {
  const { renderSubtitle, subtitleProblems, SUBTITLE_WIDTH } = await import('../src/agency/subtitles.js');
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(await renderSubtitle('Тооллогоо хэдэн өдрөөс хэдэн цаг болго'));
  assert.ok(img.width <= SUBTITLE_WIDTH && img.height > 50);
  await assert.rejects(renderSubtitle('үг '.repeat(80)), /too long/);
  assert.deepEqual(subtitleProblems([{ text: 'a', start: 0, end: 2 }, { text: 'b', start: 2, end: 4 }]), []);
  assert.equal(subtitleProblems([{ text: 'a', start: 0, end: 3 }, { text: 'b', start: 2, end: 4 }]).length, 1);
  assert.equal(subtitleProblems([{ text: 'a', start: 2, end: 1 }]).length, 1);
});

test('reels: the critic gets evenly spaced frames of a video', async () => {
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return;
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  process.env.DATABASE_URL ||= 'postgres://unused/x';
  process.env.MCP_SECRET ||= 'test-secret';
  process.env.TOKEN_ENC_KEY ||= '0'.repeat(64);
  const { framesFromFile } = await import('../src/media.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frames-'));
  try {
    const v = path.join(dir, 'v.mp4');
    spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=540x960:rate=30:duration=4', '-pix_fmt', 'yuv420p', v]);
    const { duration, frames } = await framesFromFile(v, dir, { count: 4, width: 270 });
    assert.ok(Math.abs(duration - 4) < 0.2);
    assert.equal(frames.length, 4);
    assert.ok(frames[0].at < frames[3].at);
    assert.equal(frames[0].jpeg[0], 0xff, 'JPEG bytes');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('draft_detail: full caption, critic notes, big poster and reel preview', async () => {
  const { draftDetail } = await import('../src/agency/board.js');
  const { createCanvas } = await import('@napi-rs/canvas');
  const png = await createCanvas(1080, 1350).encode('png');
  const rows = {
    1: { id: 1, page_id: 'P1', brand: 'chipmo', status: 'pending', caption: 'Урт caption '.repeat(40), idea: 'Санаа', critic: { score: 8, notes: 'Тэнцсэн' }, image_urls: ['https://x.example/a.png'] },
    2: { id: 2, page_id: 'P1', brand: 'chipmo', status: 'pending', caption: 'Reel', critic: { score: 9 }, image_urls: [], video_url: 'https://x.example/r.mp4' },
  };
  const drafts = { async get(id) { return rows[id] || null; } };
  const d1 = await draftDetail({ drafts, id: 1, readImage: async () => png, pageName: () => 'Chipmo' });
  assert.equal(d1.caption, rows[1].caption, 'caption is not cut');
  assert.equal(d1.critic.notes, 'Тэнцсэн');
  assert.match(d1.images[0], /^data:image\/jpeg;base64,/);
  assert.equal(d1.video, null);
  const d2 = await draftDetail({ drafts, id: 2, readImage: async () => png, previewOf: async () => Buffer.from('mp4') });
  assert.equal(d2.kind, 'reel');
  assert.equal(d2.video.base64, Buffer.from('mp4').toString('base64'));
  await assert.rejects(draftDetail({ drafts, id: 9, readImage: async () => png }), /No draft/);
});

test('admin: ops agents show proposals; a person marks them; only the owner runs an agent', async () => {
  const t = await startAdmin();
  try {
    const owner = await t.login({ secret: 's3cret' });
    const office = await (await t.get('/admin/office?view=list', owner)).text();
    assert.ok(office.includes('Агентуудын 1 санал шийдвэр хүлээж байна'));
    const sales = await (await t.get('/admin/office/sales', owner)).text();
    assert.ok(sales.includes('Бат &lt;b&gt;, шинэ, 2 хоног'), 'title escaped');
    assert.ok(sales.includes('Сайн байна уу?'));
    assert.ok(sales.includes('Одоо ажиллуулах'));
    const analyst = await (await t.get('/admin/office/analyst', owner)).text();
    assert.ok(analyst.includes('Шилдэг пост: тооллого'), 'latest report shown');
    assert.ok(!(await (await t.get('/admin/office/critic', owner)).text()).includes('Одоо ажиллуулах'), 'content agents have no run button');

    const staff = await t.login({ username: 'bat', secret: 'pass-word-123' });
    assert.ok(!(await (await t.get('/admin/office/sales', staff)).text()).includes('Одоо ажиллуулах'));
    const denied = await t.post('/admin/office/sales/run', {}, staff);
    assert.match(denied.headers.get('location'), /err=/);
    assert.deepEqual(t.runs, [], 'staff cannot run an agent');
    const done = await t.post('/admin/office/suggestions/1', { status: 'done' }, staff);
    assert.match(done.headers.get('location'), /ok=/);
    assert.deepEqual(t.ops.decided[0], [1, { status: 'done', by: 'Бат' }]);
    assert.equal((await t.post('/admin/office/suggestions/1', { status: 'nope' }, owner)).status, 400);

    const ran = await t.post('/admin/office/sales/run', {}, owner);
    assert.match(ran.headers.get('location'), /ok=/);
    assert.deepEqual(t.runs, ['sales']);
    assert.ok(t.store.audits.some((a) => a.action === 'ops_run'));
  } finally { t.server.close(); }
});

test('the Manager stops waiting once the last pending post is decided', async () => {
  const drafts = memDrafts(); const rows = [{ agent: 'manager', status: 'waiting', task: '2 пост зөвшөөрөл хүлээж байна' }];
  const office = { async list() { return rows; }, async setStatus(agent, v) { Object.assign(rows.find((x) => x.agent === agent), v); } };
  drafts.countPending ??= async () => drafts.rows.filter((d) => d.status === 'pending').length;
  const ap = createApprovals({ drafts, publish: async () => ({}), checkWindow: () => {}, onDecided: () => settleManager({ office, drafts }) });
  for (const caption of ['A', 'B']) await ap.submit({ pageId: '103941191433888', caption, critic: goodCritic });
  await ap.approve(1, { caption: 'A', scheduleAt: null, by: 'x' });
  assert.equal(rows[0].status, 'waiting', 'one is still open');
  await ap.reject(2, { by: 'x', note: '' });
  assert.equal(rows[0].status, 'done'); assert.equal(rows[0].task, 'Бүх пост шийдэгдсэн');
  rows[0].status = 'working';
  assert.equal(await settleManager({ office, drafts }), false, 'other work is left alone');
});
