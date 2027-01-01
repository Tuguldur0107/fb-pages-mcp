// What agents tell each other and what they do when idle.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { exchanges } from '../src/agency/talk.js';
import { createStudies, nextToStudy, parseStudy, scrub, SUBJECTS } from '../src/agency/study.js';
import { createOpsAgents } from '../src/agency/ops.js';
import { createTextLlm } from '../src/agency/llm.js';
import { AGENT_KEYS } from '../src/agency/office.js';
import { buildOffice } from '../src/agency/office-data.js';
import { scene, agentSheet, walker, talkCard } from '../src/admin/office/office-scene.js';
import { createAdminRouter } from '../src/admin.js';
import { createBotActions } from '../src/bot/actions.js';
import { createSettings } from '../src/bot/settings.js';
import { sampleDeps } from '../scripts/preview/sample.js';

const H = 3600_000; const D = 24 * H;
const NOW = Date.parse('2027-01-05T04:00:00Z'); // Tuesday 12:00 in Ulaanbaatar
const ago = (x) => new Date(NOW - x);

test('exchanges come only from records, grouped and in order', () => {
  const draft = (id, a, extra = {}) => ({ id, idea: `Санаа ${id}`, critic: { score: 8, notes: 'Баримт таарна.' }, status: 'pending', created_at: ago(a), ...extra });
  const x = exchanges({
    now: NOW,
    drafts: [draft(1, 30 * H, { status: 'published', decided_at: ago(2 * H), schedule_at: ago(-D) }), draft(2, 29 * H, { status: 'published', decided_at: ago(2 * H - 60_000) }), draft(3, 28 * H, { video_url: 'https://x/v.mp4', status: 'rejected', decided_at: ago(H), note: 'Дуу удаан' }), draft(4, 20 * D), draft(5, -H)],
    leads: [{ id: 7, name: 'Нууц Нэр', phone: '99112233', created_at: ago(5 * H) }],
    events: [{ kind: 'unknown', question: 'Лизинг бий юу?', created_at: ago(4 * H) }, { kind: 'handoff', question: 'x', created_at: ago(4 * H) }],
    reports: [{ agent: 'analyst', created_at: ago(3 * H), data: { pages: [{ posts: 3, reach: 400 }, { posts: 1, reach: 20 }] } }],
    suggestions: [{ agent: 'sales', kind: 'follow_up', created_at: ago(6 * H) }, { agent: 'sales', kind: 'follow_up', created_at: ago(6 * H) }, { agent: 'kb', kind: 'improve', created_at: ago(H) }],
    studies: [{ agent: 'copywriter', status: 'done', to_agent: 'strategist', finding: 'Олдвор', finished_at: ago(H / 2) }, { agent: 'designer', status: 'thin', to_agent: 'composer', finding: 'Цөөн', finished_at: ago(H) }],
    messages: [{ from_agent: 'critic', to_agent: 'composer', text: 'CTA-г томсго', draft_id: 1, created_at: ago(29.5 * H) }, { from_agent: 'nobody', to_agent: 'critic', text: 'x', created_at: ago(H) }],
  });
  assert.deepEqual(x.map((e) => `${e.from}>${e.to}: ${e.text}`), [
    'strategist>copywriter: Санаа 1', 'composer>critic: #1 постер шалгуулахаар өгсөн', 'critic>composer: CTA-г томсго',
    'strategist>copywriter: Санаа 2', 'composer>critic: #2 постер шалгуулахаар өгсөн', 'strategist>copywriter: Санаа 3', 'video>critic: #3 reel шалгуулахаар өгсөн',
    'sales>manager: 2 лидийг дагах санал бэлдлээ', 'support>sales: Шинэ лид #7 бүртгэлээ', 'support>kb: Хариулж чадсангүй: «Лизинг бий юу?»', 'analyst>strategist: 7 хоногийн тайлан: 4 пост, 420 үзэлт',
    'manager>strategist: 2 пост батлагдлаа: #1, #2', 'manager>video: #3 буцаагдлаа: Дуу удаан', 'copywriter>strategist: Олдвор']);
  assert.equal(x[1].reply, '8/10. Баримт таарна.');
  assert.ok(!JSON.stringify(x).includes('Нууц') && !JSON.stringify(x).includes('99112233'), 'no customer details');
  assert.deepEqual(exchanges({ now: NOW }), []);
});

test('whose turn it is to study: idle, in working hours, one at a time, one open proposal each', () => {
  const now = new Date(NOW); const base = { desks: [], studies: [], pending: [], now };
  assert.equal(nextToStudy(base), 'manager');
  assert.equal(nextToStudy({ ...base, now: new Date(NOW + 11 * H) }), null, '23:00');
  assert.equal(nextToStudy({ ...base, desks: [{ agent: 'manager', updated_at: ago(H) }] }), 'strategist', 'just worked');
  assert.equal(nextToStudy({ ...base, pending: [{ agent: 'manager', kind: 'improve' }, { agent: 'strategist', kind: 'kb_edit' }] }), 'strategist', 'waits for the owner first');
  const done = (agent, a, status = 'done') => ({ agent, status, created_at: ago(a) });
  assert.equal(nextToStudy({ ...base, studies: [done('kb', 10 * 60_000)] }), null, 'the team studies one after another');
  assert.equal(nextToStudy({ ...base, studies: AGENT_KEYS.map((k, i) => done(k, (80 - i) * H)) }), 'manager', 'the longest ago first, after three days');
  assert.equal(nextToStudy({ ...base, studies: AGENT_KEYS.map((k) => done(k, 2 * D)) }), null);
  assert.equal(nextToStudy({ ...base, studies: AGENT_KEYS.map((k) => done(k, 2 * D, k === 'video' ? 'thin' : 'done')) }), 'video', 'a thin one is tried again sooner');
});

test('the answer is read strictly; numbers and addresses of people are removed from the facts', () => {
  assert.deepEqual(parseStudy('**СЭДЭВ:** Уриалга\nОЛСОН: 8-ын 6 нь DEMO.\nХоёр мөр.\nСАНАЛ: Өөр уриалга турш.\nХЭНД: designer', { agent: 'copywriter', to: 'strategist' }), { topic: 'Уриалга', finding: '8-ын 6 нь DEMO. Хоёр мөр.', proposal: 'Өөр уриалга турш.', to: 'designer' });
  assert.equal(parseStudy('СЭДЭВ: x\nОЛСОН: хангалтгүй\nСАНАЛ: алга', { agent: 'kb', to: 'support' }), null);
  assert.equal(parseStudy('Уучлаарай', { agent: 'kb', to: 'support' }), null);
  const r = parseStudy('ОЛСОН: а\nСАНАЛ: алга\nХЭНД: kb', { agent: 'kb', to: 'support' });
  assert.equal(r.proposal, null); assert.equal(r.to, 'support', 'never to itself');
  assert.equal(scrub('Залга 9911-2233, a.b@c.mn https://x.mn/1 2,500 шошго'), 'Залга [дугаар], [имэйл] [холбоос] 2,500 шошго');
  assert.deepEqual(Object.keys(SUBJECTS).sort(), [...AGENT_KEYS].sort(), 'every agent has something to look into');
  for (const s of Object.values(SUBJECTS)) assert.ok(AGENT_KEYS.includes(s.to));
});

function studyDeps({ answer = 'СЭДЭВ: Сэдэв\nОЛСОН: 5-ын 3.\nСАНАЛ: Өөр уриалга турш.\nХЭНД: strategist', canSpend } = {}) {
  const s = sampleDeps(); const rows = []; const asked = []; const added = [];
  const deps = {
    studies: { async start(agent) { rows.push({ id: rows.length + 1, agent, status: 'working', created_at: new Date() }); return rows.length; }, async finish(id, v) { Object.assign(rows[id - 1], v); }, async list() { return rows; } },
    ops: { async listSuggestions({ status }) { return status === 'dismissed' ? [{ kind: 'improve', title: 'Хуучин санал' }] : []; }, async addSuggestion(x) { added.push(x); return x; } },
    office: { async list() { return []; }, async doneCounts() { return { critic: { week: 2, month: 5 } }; } },
    drafts: s.deps.agency.drafts, store: s.deps.store, pages: async () => [{ id: '103', name: 'Chipmo', brand: 'chipmo' }],
    posts: async () => [{ created_time: '2027-01-02T12:00:00Z', message: 'Бичээрэй 88001122', views: 10 }], kb: async () => '# Үнэ\nx',
    llm: { async text(system, user, max, o) { asked.push({ system, user, o }); if (answer instanceof Error) throw answer; return answer; } },
    model: 'm', tzOffsetMinutes: 480, canSpend, now: () => new Date(NOW),
  };
  return { deps, rows, asked, added };
}

test('a study reads real records, stores the finding and leaves one proposal', async () => {
  const f = studyDeps();
  const r = await createStudies(f.deps).run('copywriter');
  assert.equal(r.status, 'done');
  assert.deepEqual([f.rows[0].status, f.rows[0].to, f.rows[0].finding], ['done', 'strategist', '5-ын 3.']);
  assert.deepEqual(f.added, [{ agent: 'copywriter', kind: 'improve', ref: 'improve:copywriter', title: 'Өөр уриалга турш.', body: '5-ын 3.' }]);
  assert.match(f.asked[0].user, /Хуучин санал/, 'a refused idea is not repeated');
  assert.match(f.asked[0].user, /\[дугаар\]/);
  assert.deepEqual(f.asked[0].o, { model: 'm', purpose: 'study:copywriter' });
  for (const k of AGENT_KEYS) { const g = studyDeps(); await createStudies(g.deps).run(k); assert.ok(!/5550|А\. Болд|Сараа/.test(g.asked[0]?.user || ''), `${k}: no customer details reach the study`); }
});

test('too few records or a failed call: no proposal; the daily limit and a missing key stop it', async () => {
  let f = studyDeps(); f.deps.drafts = { async list() { return []; } }; f.deps.posts = async () => [];
  assert.equal((await createStudies(f.deps).run('designer')).status, 'thin');
  assert.equal(f.asked.length, 0, 'no AI call for nothing');
  f = studyDeps({ answer: new Error('overloaded') });
  await assert.rejects(createStudies(f.deps).run('critic'), /overloaded/);
  assert.equal(f.rows[0].status, 'failed'); assert.equal(f.added.length, 0);
  f = studyDeps({ canSpend: async () => false });
  assert.equal(await createStudies(f.deps).tick(), null); assert.equal(f.rows.length, 0);
  f = studyDeps(); f.deps.llm = null;
  assert.equal(await createStudies(f.deps).tick(), null);
  f = studyDeps();
  assert.equal((await createStudies(f.deps).tick()).agent, 'manager');
});

test('an accepted improvement becomes part of the agent\'s instructions', async () => {
  const asked = [];
  const a = createOpsAgents({
    now: () => new Date(NOW), office: { async setStatus() {} }, notify: { async send() {} }, pages: async () => [], posts: async () => [],
    ops: { async listSuggestions({ agent, status }) { return agent === 'analyst' && status === 'done' ? [{ kind: 'improve', title: 'Цагаар нь ангил' }, { kind: 'x', title: 'биш' }] : []; }, async addReport() {} },
    llm: { async text(system) { asked.push(system); return 'ok'; } },
  });
  await a.run.analyst();
  assert.match(asked[0], /- Цагаар нь ангил$/);
});

test('the scene: everybody is busy, talk is shown, staff do not read about posts', async () => {
  const s = sampleDeps();
  const d = await buildOffice({ ...s.deps, owner: true });
  const pose = (k) => d.agents.find((a) => a.key === k).pose;
  assert.equal(pose('video'), 'study');
  assert.ok(!d.agents.some((a) => a.pose === 'sleep'));
  const critic = d.talk.find((x) => x.to === 'critic' && x.id === 31);
  assert.equal(critic.reply, '8/10. Хүн байхгүй постер. Шинэ тоо, үнэ байхгүй.');
  assert.ok(critic.pic);
  const html = scene(d);
  assert.ok(html.includes('Хоорондын яриа') && html.includes('Poster Artist') && !html.includes('Шүүмжлэгч'));
  assert.ok(agentSheet(d, 'copywriter').includes('data-s="done"') && agentSheet(d, 'copywriter').includes('Долоо хоногт хоёр постыг'));
  assert.ok(walker('composer', critic).includes('thumb/31'));

  const staff = await buildOffice({ ...s.deps, owner: false });
  const text = JSON.stringify(staff);
  for (const secret of ['Долоо хоногт хоёр', 'DEMO гээд', 'барааны тоог', 'Жишээ санаа', 'thumb/']) assert.ok(!text.includes(secret), secret);
  assert.ok(staff.talk.length && talkCard(staff).includes('Мэдээлэл дамжуулсан'));
  assert.ok(!agentSheet(staff, 'copywriter').includes('data-a="study"'));
});

test('dashboard: the owner accepts, withdraws and starts studies; staff cannot', async () => {
  const s = sampleDeps(); const app = express();
  app.use(createAdminRouter({ ...s.deps, actions: createBotActions({ store: s.deps.store, messenger: s.deps.messenger, pauseHours: 24 }), settings: createSettings({ store: s.deps.store, env: {} }) }));
  const server = await new Promise((r) => { const x = app.listen(0, () => r(x)); }); const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = (uid) => { const p = `${Date.now() + 8 * H}.${Date.now()}.${uid}`; return `admin_session=${p}.${crypto.createHmac('sha256', 'k'.repeat(32)).update(`admin:${p}${uid ? '' : ':sample-only'}`).digest('base64url')}`; };
  const post = async (p, body, uid = 0) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: base, cookie: cookie(uid) }, body: new URLSearchParams(body).toString() })).json();
  const page = async (p, uid = 0) => (await fetch(base + p, { headers: { cookie: cookie(uid) } })).text();
  try {
    assert.ok(!(await page('/admin/office/copywriter', 1)).includes('Ажлаа сайжруулах нь'));
    assert.ok((await page('/admin/office/copywriter')).includes('Долоо хоногт хоёр постыг DEMO'));
    assert.equal((await post('/admin/office/suggestions/3', { status: 'done' }, 1)).ok, false, 'staff');
    assert.equal((await post('/admin/office/copywriter/study', {}, 1)).ok, false, 'staff');
    assert.equal((await post('/admin/office/suggestions/1', { status: 'done' }, 1)).ok, true, 'lead proposals stay open to staff');
    assert.equal((await post('/admin/office/suggestions/3', { status: 'done' })).ok, true);
    assert.ok((await page('/admin/office/copywriter')).includes('Мөрдөж байгаа'));
    assert.equal((await post('/admin/office/suggestions/3', { status: 'withdrawn' })).ok, true);
    assert.equal((await post('/admin/office/suggestions/3', { status: 'withdrawn' })).ok, false);
    assert.equal((await post('/admin/office/designer/study', {})).ok, true);
    assert.equal((await post('/admin/office/designer/study', {})).ok, false, 'not twice in two minutes');
    assert.deepEqual(s.calls.filter((c) => c[0] === 'audit').map((c) => c[1]), ['suggestion_done', 'improve_done', 'improve_withdrawn', 'agent_study']);
  } finally { server.close(); }
});

test('the AI gets room to think beside its answer, and a cut answer is a failure, not a finding', async () => {
  const bodies = []; const saved = []; let res;
  const llm = createTextLlm({ create: async (b) => { bodies.push(b); return res; }, defaultModel: 'claude-haiku-5-5', saveUsage: async (...x) => { saved.push(x); } });
  res = { stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 4 }, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: ' ОЛСОН: а ' }] };
  assert.equal(await llm.text('s', 'u', 500, { purpose: 'study:kb' }), 'ОЛСОН: а');
  assert.ok(bodies[0].max_tokens >= 3000); assert.equal(bodies[0].output_config.effort, 'medium');
  await llm.text('s', 'u', 500, { model: 'claude-haiku-4-5' });
  assert.equal(bodies[1].output_config, undefined);
  res = { stop_reason: 'max_tokens', usage: { input_tokens: 9, output_tokens: 3500 }, content: [{ type: 'thinking', thinking: '' }] };
  await assert.rejects(llm.text('s', 'u', 500), /max_tokens/);
  assert.equal(saved.length, 3, 'a cut answer costs too');
  const { deps, rows } = studyDeps(); deps.llm = llm;
  await assert.rejects(createStudies(deps).run('copywriter'));
  assert.equal(rows[0].status, 'failed');
});
