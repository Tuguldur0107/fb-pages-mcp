import test from 'node:test';
import assert from 'node:assert/strict';

import {
  scoreLead, inMessagingWindow, followUpsDue, analyzePosts, groupQuestions, dueAgents, morningText, createOpsAgents,
} from '../src/agency/ops.js';

const H = 3_600_000;
const D = 24 * H;
// 2027-01-04 is a Monday; 01:30 UTC = 09:30 Ulaanbaatar.
const MON_0930 = new Date('2027-01-04T01:30:00Z');

test('lead score: contact details and buying words count, silence and closed deals do not', () => {
  const now = new Date();
  const hot = scoreLead({ phone: '99112233', company: 'Номин', need: 'Үнийн санал авмаар байна', status: 'new', created_at: now }, { now, lastUserAt: now });
  const cold = scoreLead({ need: 'сонирхож байна', status: 'new', created_at: new Date(now - 20 * D) }, { now });
  assert.ok(hot.score >= 80, `hot ${hot.score}`);
  assert.ok(hot.reasons.includes('утас өгсөн'));
  assert.ok(cold.score < 20, `cold ${cold.score}`);
  assert.equal(scoreLead({ phone: '1', status: 'won', created_at: now }, { now }).score, 0);
});

test('follow-ups: due by status age, closed leads skipped, 24h messaging window', () => {
  const now = new Date();
  const leads = [
    { id: 1, status: 'new', created_at: new Date(now - 2 * D) },
    { id: 2, status: 'new', created_at: new Date(now - 2 * H) },
    { id: 3, status: 'contacted', created_at: new Date(now - 10 * D), updated_at: new Date(now - 4 * D) },
    { id: 4, status: 'quoted', created_at: new Date(now - 10 * D), updated_at: new Date(now - 2 * D) },
    { id: 5, status: 'won', created_at: new Date(now - 30 * D) },
  ];
  assert.deepEqual(followUpsDue(leads, now).map((d) => d.lead.id), [3, 1]);
  assert.ok(inMessagingWindow(new Date(now - 23 * H), now));
  assert.ok(!inMessagingWindow(new Date(now - 25 * H), now));
  assert.ok(!inMessagingWindow(null, now));
});

test('analyst: posts before the count-from day are left out, best post first', () => {
  const r = analyzePosts([
    { id: 'a', created_time: '2026-12-28T12:00:00Z', reactions: 0, comments: 0, shares: 0, views: 1 },
    { id: 'b', created_time: '2027-01-02T12:00:00Z', reactions: 5, comments: 2, shares: 1, views: 300, message: 'Тооллого' },
    { id: 'c', created_time: '2027-01-03T12:00:00Z', reactions: 1, comments: 0, shares: 0, views: 80 },
  ], { countFrom: '2027-01-01T00:00:00+08:00' });
  assert.equal(r.posts, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.reach, 380);
  assert.equal(r.best[0].id, 'b');
});

test('kb: questions grouped by wording and brand, most asked first', () => {
  const g = groupQuestions([
    { id: 1, brand: 'chipmo', kind: 'unknown', question: 'Хүргэлт хэд хоног вэ?' },
    { id: 2, brand: 'chipmo', kind: 'handoff', question: 'хүргэлт хэд хоног вэ' },
    { id: 3, brand: 'entry', kind: 'unknown', question: 'Хүргэлт хэд хоног вэ?' },
    { id: 4, brand: 'chipmo', kind: 'unknown', question: null, detail: null },
  ]);
  assert.equal(g.length, 2);
  assert.equal(g[0].count, 2);
  assert.deepEqual(g[0].kinds.sort(), ['handoff', 'unknown']);
});

test('schedule: manager and sales daily after 09:00, analyst and kb on Mondays, once a day', () => {
  assert.deepEqual(dueAgents(new Date('2027-01-04T00:30:00Z'), {}), [], 'before 09:00 nothing runs');
  assert.deepEqual(dueAgents(MON_0930, {}), ['manager', 'sales', 'analyst', 'kb']);
  assert.deepEqual(dueAgents(MON_0930, { manager: '2027-01-04', sales: '2027-01-04', analyst: '2027-01-04', kb: '2027-01-04' }), []);
  assert.deepEqual(dueAgents(new Date('2027-01-05T01:30:00Z'), { manager: '2027-01-04', sales: '2027-01-04' }), ['manager', 'sales'], 'Tuesday: no weekly agents');
});

test('morning report text', () => {
  const t = morningText({ date: '2027-01-04', pending: 2, scheduledToday: [{ time: '18:00', text: 'Chipmo: Тооллого' }], newLeads: 1, due: 3, unknown: 4, suggestions: 5, idleAgents: ['Бичлэг эвлүүлэгч'] });
  for (const s of ['2 пост', '18:00 Chipmo', '1 шинэ лид', '3 лид дагах', '4 асуултад', '5 санал', 'Бичлэг эвлүүлэгч']) assert.ok(t.includes(s), s);
});

function fakes({ leads = [], lastUser = {}, events = [], posts = {}, scheduled = {}, llm = true } = {}) {
  const sent = [];
  const suggestions = [];
  const reports = [];
  const statuses = [];
  const settings = new Map();
  const prompts = [];
  const deps = {
    now: () => MON_0930,
    tzOffsetMinutes: 480,
    countFrom: '2027-01-01T00:00:00+08:00',
    store: {
      async listLeads() { return leads; },
      async lastUserMessageAt(convId) { return lastUser[convId] || null; },
      async listEvents() { return events; },
      async getSetting(k) { return settings.get(k) ?? null; },
      async setSetting(k, v) { settings.set(k, JSON.parse(JSON.stringify(v))); },
    },
    ops: {
      async addSuggestion(s) { const i = suggestions.findIndex((x) => x.ref === s.ref && x.agent === s.agent); if (i >= 0) suggestions[i] = s; else suggestions.push(s); return s; },
      async countSuggestions() { return suggestions.length; },
      async addReport(r) { reports.push(r); return { id: reports.length }; },
    },
    office: { async setStatus(agent, v) { statuses.push([agent, v.status, v.task]); }, async list() { return []; } },
    drafts: { async countPending() { return 1; } },
    notify: { async send(t) { sent.push(t); return true; } },
    llm: llm ? { async text(system, user) { prompts.push(user); return 'Сайн байна уу! Таны асуултад хариулах гэсэн юм. Танд тохирох цаг хэзээ вэ?'; } } : null,
    pages: async () => [{ id: 'P1', name: 'Chipmo', brand: 'chipmo' }],
    posts: async (id) => posts[id] || [],
    scheduled: async (id) => scheduled[id] || [],
    kb: async () => 'Chipmo мэдлэг',
    watchAgents: [['video', 'Бичлэг эвлүүлэгч']],
  };
  return { deps, sent, suggestions, reports, statuses, settings, prompts };
}

test('sales agent: drafts a follow-up only inside the 24h window, never sends it, Telegram summary', async () => {
  const f = fakes({
    leads: [
      { id: 1, name: 'Бат', phone: '99112233', need: 'үнийн санал', status: 'new', created_at: new Date(MON_0930 - 2 * D), conversation_id: 11 },
      { id: 2, name: 'Сараа', phone: '88001122', need: 'демо', status: 'new', created_at: new Date(MON_0930 - 3 * D), conversation_id: 12 },
      { id: 3, name: 'Дорж', status: 'won', created_at: new Date(MON_0930 - 9 * D) },
    ],
    lastUser: { 11: new Date(MON_0930 - 2 * H), 12: new Date(MON_0930 - 3 * D) },
  });
  const r = await createOpsAgents(f.deps).run.sales();
  assert.equal(r.open, 2);
  assert.equal(r.due, 2);
  const bat = f.suggestions.find((s) => s.ref === 'lead:1');
  const saraa = f.suggestions.find((s) => s.ref === 'lead:2');
  assert.match(bat.body, /^Ноорог/);
  assert.match(saraa.body, /24 цаг хаагдсан/);
  assert.match(saraa.body, /88001122/);
  assert.equal(f.prompts.length, 1, 'AI is asked only for the lead inside the window');
  assert.match(f.sent[0], /Борлуулалт/);
  assert.match(f.sent[0], /хүн уншина/);
  assert.deepEqual(f.statuses.map((s) => s[1]), ['working', 'done']);
});

test('analyst agent: report saved and sent, old posts not counted', async () => {
  const f = fakes({ posts: { P1: [
    { id: 'old', created_time: '2026-12-30T12:00:00Z', reactions: 0, views: 0 },
    { id: 'new', created_time: '2027-01-02T12:00:00Z', reactions: 4, comments: 1, views: 120, message: 'Шинэ жил' },
  ] } });
  const r = await createOpsAgents(f.deps).run.analyst();
  assert.equal(r.pages[0].posts, 1);
  assert.equal(r.pages[0].skipped, 1);
  assert.equal(f.reports.length, 1);
  assert.match(f.reports[0].text, /тооцоогүй/);
  assert.match(f.sent[0], /Анализч/);
});

test('kb agent: proposals per question group, rules-only text without AI', async () => {
  const f = fakes({ llm: false, events: [
    { id: 1, brand: 'chipmo', kind: 'unknown', question: 'Баталгаат хугацаа хэд вэ?' },
    { id: 2, brand: 'chipmo', kind: 'unknown', question: 'баталгаат хугацаа хэд вэ' },
  ] });
  const r = await createOpsAgents(f.deps).run.kb();
  assert.equal(r.suggestions, 1);
  assert.match(f.suggestions[0].title, /2 удаа/);
  assert.match(f.suggestions[0].body, /AI холбогдоогүй/);
  assert.match(f.sent[0], /хүн батлахаас өмнө өөрчлөхгүй/);
});

test('manager agent and tick: runs due agents once per day, morning report lists today\'s posts', async () => {
  const f = fakes({ scheduled: { P1: [{ message: 'Тооллого', scheduled_publish_time: String(Math.floor(new Date('2027-01-04T10:00:00Z').getTime() / 1000)) }] } });
  const agents = createOpsAgents(f.deps);
  assert.deepEqual(await agents.tick(), ['manager', 'sales', 'analyst', 'kb']);
  assert.deepEqual(await agents.tick(), [], 'second tick the same day runs nothing');
  const morning = f.sent.find((t) => t.startsWith('☀️'));
  assert.match(morning, /18:00 Chipmo: Тооллого/);
  assert.match(morning, /1 пост таны зөвшөөрлийг/);
  assert.match(morning, /Бичлэг эвлүүлэгч/, 'idle content agents are named');
  assert.deepEqual(f.settings.get('agency_ops_last_run'), { manager: '2027-01-04', sales: '2027-01-04', analyst: '2027-01-04', kb: '2027-01-04' });
});

test('an agent that fails shows the error on its desk and does not stop the others', async () => {
  const f = fakes();
  f.deps.store.listLeads = async () => { throw new Error('db down'); };
  const ran = await createOpsAgents(f.deps).tick();
  assert.ok(ran.includes('analyst'));
  assert.ok(f.statuses.some(([a, s, task]) => a === 'manager' && s === 'idle' && /db down/.test(task)));
  assert.ok(f.reports.length === 1, 'analyst still ran');
});

test('postgres: suggestions and reports tables', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' }, async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.MCP_SECRET ||= 'test-secret';
  process.env.TOKEN_ENC_KEY ||= '0'.repeat(64);
  const { pool, migrate } = await import('../src/db.js');
  const { createOpsStore } = await import('../src/agency/ops.js');
  try {
    await pool.query('DROP TABLE IF EXISTS agency_suggestions, agency_reports CASCADE');
    await migrate();
    await migrate();
    const ops = createOpsStore(pool);
    const a = await ops.addSuggestion({ agent: 'sales', kind: 'follow_up', ref: 'lead:1', title: 'Бат', body: 'v1' });
    const b = await ops.addSuggestion({ agent: 'sales', kind: 'follow_up', ref: 'lead:1', title: 'Бат', body: 'v2' });
    assert.equal(a.id, b.id, 'a second run refreshes the open proposal');
    assert.equal((await ops.listSuggestions({ agent: 'sales' }))[0].body, 'v2');
    assert.equal(await ops.countSuggestions(), 1);
    assert.equal(await ops.decide(a.id, { status: 'done', by: 'Бат' }), true);
    assert.equal(await ops.decide(a.id, { status: 'dismissed', by: 'Бат' }), false, 'decided once');
    const c = await ops.addSuggestion({ agent: 'sales', kind: 'follow_up', ref: 'lead:1', title: 'Бат', body: 'v3' });
    assert.notEqual(c.id, a.id, 'after a decision a new proposal is a new row');
    await ops.addReport({ agent: 'analyst', periodStart: new Date(), periodEnd: new Date(), data: { pages: [{ posts: 2 }] }, text: 'тайлан' });
    const [r] = await ops.latestReports({ agent: 'analyst' });
    assert.equal(r.data.pages[0].posts, 2);
  } finally { await pool.end(); }
});
