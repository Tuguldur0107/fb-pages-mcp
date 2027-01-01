// The office chat: what the agent is told, what it may start, and that nothing in it publishes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createChats, toMessages, TOOLS, ChatError } from '../src/agency/chat.js';
import { createWorker, nextReel } from '../src/agency/tasks.js';
import { createMaker } from '../src/agency/maker.js';
import { createTextLlm, inputTokens } from '../src/agency/llm.js';
import { createApprovals, draftProblems } from '../src/agency/drafts.js';
import { createAutolog } from '../src/agency/autolog.js';
import { reelProblems, reelLength } from '../src/agency/reel-script.js';
import { renderReel } from '../src/agency/reel.js';
import { chatList, agentSheet, scene } from '../src/admin/office/office-scene.js';
import { buildOffice } from '../src/agency/office-data.js';
import { sampleDeps } from '../scripts/preview/sample.js';

const H = 3_600_000; const D = 24 * H;
const NOW = new Date('2027-01-02T02:00:00Z'); // Saturday 10:00 in Ulaanbaatar
const quiet = async (fn) => { const log = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = log; } };

function office() {
  const rows = [];
  return { rows, async setStatus(agent, v) { rows.push({ agent, ...v }); }, async list() { const m = new Map(); for (const r of rows) m.set(r.agent, { updated_at: NOW, ...r }); return [...m.values()]; } };
}
function chatSetup({ converse, ...more } = {}) {
  const kept = []; const made = []; const said = []; const rules = []; const seen = []; let kicks = 0;
  const deps = {
    llm: { async converse(v) { seen.push(v); return converse ? converse(v) : 'Сайн, та?'; } }, model: 'm',
    chats: { async list(a) { return kept.filter((x) => x.agent === a); }, async add(x) { kept.push(x); return x; } },
    tasks: { async list() { return []; }, async add(x) { const t = { id: made.length + 1, status: 'open', ...x }; made.push(t); return t; } },
    kick() { kicks += 1; }, ops: { async listSuggestions() { return rules; }, async addSuggestion(x) { rules.push({ id: 5, ...x }); return { id: 5 }; }, async decide(id, v) { rules.at(-1).decided = v; return true; } },
    office: office(), drafts: { async list() { return [{ id: 7, brand: 'chipmo', status: 'published', schedule_at: new Date(NOW.getTime() + D), caption: 'Тооллого\nхурдан', created_at: NOW }]; } },
    talk: { async add(x) { said.push(x); } }, records: async (a) => [`${a}-ийн бүртгэл`], kb: async (b) => `${b} мэдлэг`, now: () => NOW, ...more,
  };
  return { chats: createChats(deps), kept, made, said, rules, seen, kicks: () => kicks };
}

test('chat: the agent knows its role, records and the plan; both messages are kept', async () => {
  const s = chatSetup();
  assert.equal((await s.chats.send('video', ' Сайн уу ')).reply, 'Сайн, та?');
  const { system, messages, model, purpose } = s.seen[0];
  assert.ok(system.includes('Чи бол Video Editor') && system.includes('video-ийн бүртгэл') && system.includes('#7 chipmo пост, 2027-01-03 10:00, товлогдсон'));
  assert.deepEqual([model, purpose], ['m', 'chat:video']);
  assert.deepEqual(messages, [{ role: 'user', content: '[Бямба 2027-01-02 10:00]\nСайн уу' }]);
  assert.deepEqual(s.kept.map((x) => [x.role, x.text]), [['owner', 'Сайн уу'], ['agent', 'Сайн, та?']]);
  assert.equal(s.kicks(), 1);
});

test('chat: no tool can publish, send, delete or spend', () => {
  assert.deepEqual(TOOLS.map((x) => x.name), ['give_task', 'keep_rule', 'read_knowledge', 'read_records']);
  assert.deepEqual(TOOLS[0].input_schema.properties.kind.enum, ['reel', 'poster', 'report', 'note']);
});

test('chat: work goes to the one who does it, and the office sees it passed on', async () => {
  const out = [];
  const s = chatSetup({ async converse({ run }) {
    out.push(await run('give_task', { kind: 'reel', agent: 'copywriter', brand: 'chipmo', text: 'Архивын тухай', when: '2027-01-05 20:00' }));
    for (const bad of [{ kind: 'reel', agent: 'video', text: 'x' }, { kind: 'report', agent: 'video', text: 'x' }, { kind: 'poster', agent: 'composer', brand: 'entry', text: 'x', when: '2027-01-01 20:00' }, { kind: 'publish', agent: 'video', text: 'x' }, { kind: 'note', agent: 'video', text: ' ' }]) await assert.rejects(run('give_task', bad));
    await assert.rejects(run('publish_post', {}));
    assert.equal(await run('read_knowledge', { brand: 'entry' }), 'entry мэдлэг');
    await run('keep_rule', { rule: 'Үргэлж асуултаар эхэл.' });
    return 'Video Editor эхэллээ.';
  } });
  const r = await s.chats.send('copywriter', 'Архивын reel хийлгээч');
  assert.match(out[0], /^Эхэлсэн/);
  assert.deepEqual(s.made.map((x) => [x.agent, x.kind, x.brand, x.askedIn, x.scheduleAt.toISOString()]), [['video', 'reel', 'chipmo', 'copywriter', '2027-01-05T12:00:00.000Z']]);
  assert.equal(r.started.length, 1);
  assert.deepEqual(s.said, [{ from: 'copywriter', to: 'video', text: 'Эзэмшигчээс: Архивын тухай' }]);
  assert.deepEqual([s.rules[0].agent, s.rules[0].kind, s.rules[0].decided.status], ['copywriter', 'improve', 'done']);
});

test('chat: a failed answer keeps nothing, except when work has already started', () => quiet(async () => {
  const s = chatSetup({ async converse() { throw new Error('529 overloaded'); } });
  await assert.rejects(s.chats.send('kb', 'Юу байна?'), (e) => e instanceof ChatError && !e.message.includes('529'));
  assert.equal(s.kept.length, 0);
  const w = chatSetup({ async converse({ run }) { await run('give_task', { kind: 'report', agent: 'kb', text: 'Одоо хяна' }); throw new Error('cut'); } });
  assert.equal((await w.chats.send('kb', 'Хяна')).reply, 'За, эхэллээ.');
  assert.equal(w.kept.length, 2);
}));

test('chat: one answer at a time, a daily limit, and refused input', async () => {
  let go; const s = chatSetup({ converse: () => new Promise((ok) => { go = () => ok('За'); }) });
  const first = s.chats.send('sales', 'А');
  await assert.rejects(s.chats.send('sales', 'Б'), /хариулж байна/);
  await new Promise((ok) => { setTimeout(ok, 5); }); go(); await first;
  await assert.rejects(chatSetup({ canSpend: async () => false }).chats.send('sales', 'А'), /төсөв/);
  for (const [a, x] of [['nobody', 'А'], ['sales', '  '], ['sales', 'я'.repeat(2001)]]) await assert.rejects(s.chats.send(a, x), ChatError);
  await assert.rejects(chatSetup({ llm: null }).chats.send('sales', 'А'), /AI/);
});

test('history: starts with the owner and alternates', () => {
  const m = (role, text) => ({ role, text });
  assert.deepEqual(toMessages([m('agent', 'Reel бэлэн'), m('owner', 'А'), m('agent', 'Б'), m('agent', 'Reel #5 бэлэн')], 'В').map((x) => [x.role, x.content]), [['user', 'А'], ['assistant', 'Б\n\nReel #5 бэлэн'], ['user', 'В']]);
});

test('llm: tool rounds keep the thinking blocks, failures are told to the model, cached input is priced', async () => {
  const bodies = []; const saved = [];
  const replies = [
    { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'Харъя.' }, { type: 'tool_use', id: 'a', name: 'ok', input: {} }, { type: 'tool_use', id: 'b', name: 'bad', input: {} }], usage: { input_tokens: 10, cache_creation_input_tokens: 4000, output_tokens: 5 } },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Болсон.' }], usage: { input_tokens: 10, cache_read_input_tokens: 4000, output_tokens: 5 } },
  ];
  const llm = createTextLlm({ create: async (b) => { bodies.push(structuredClone(b)); return replies.shift(); }, defaultModel: 'claude-sonnet-5-5', saveUsage: async (...x) => { saved.push(x); } });
  const out = await llm.converse({ system: 'S', messages: [{ role: 'user', content: 'x' }], tools: [], async run(n) { if (n === 'bad') throw new Error('болохгүй'); return 'за'; } });
  assert.equal(out, 'Харъя.\n\nБолсон.');
  assert.equal(bodies[1].messages[1].content[0].type, 'thinking');
  assert.deepEqual(bodies[1].messages[2].content.map((r) => [r.tool_use_id, r.content, !!r.is_error]), [['a', 'за', false], ['b', 'болохгүй', true]]);
  assert.deepEqual(saved.map((x) => x[2].input_tokens), [5010, 210]);
  assert.equal(inputTokens(undefined), 0);
});

// ---------- Reels and posters made on the server
const SCRIPT = { idea: 'Архив', caption: 'Хавтас хайж суудаг уу?\n\n#Chipmo', scenes: [{ kind: 'hook', text: 'Нэг хавтас хайхад хэдэн цаг вэ?', accent: 'хэдэн цаг' }, { kind: 'product', text: 'Уншигчаар алхаад олно', product: 'c72' }, { kind: 'list', text: 'Юунд тохирох вэ?', items: ['Архив', 'Агуулах'] }, { kind: 'number', text: 'Энгийн шошго', number: { value: 300, unit: '₮' } }, { kind: 'end', text: '30 минутад үзүүлье', cta: '«DEMO»' }] };
const GOOD = { score: 8, people_shown: false, brand_ok: true, facts_ok: true, language_ok: true, notes: 'Тод, ойлгомжтой.', fix: '' };

function makerSetup(answers, more = {}) {
  const rows = more.rows || []; const asked = []; const said = []; const drawn = []; const desk = office();
  const drafts = { async list() { return rows; }, async create(d) { const x = { id: 40 + rows.length, page_id: d.pageId, brand: d.brand, caption: d.caption, video_url: d.videoUrl, image_urls: d.imageUrls, schedule_at: d.scheduleAt, critic: d.critic, idea: d.idea, status: 'pending', created_at: NOW }; rows.push(x); return x; } };
  const published = [];
  const maker = createMaker({
    llm: { async json(system, user, schema, max, o) { asked.push({ system, user, purpose: o.purpose }); return structuredClone(answers.shift()); } }, model: 'm',
    kb: async () => 'Энгийн шошго 300₮', drafts, approvals: createApprovals({ drafts, publish: async (...x) => published.push(x), checkWindow() {} }), office: desk, talk: { async add(x) { said.push(x); } }, ops: { async listSuggestions() { return []; } },
    pages: async () => [{ id: '103941191433888', name: 'Chipmo', brand: 'chipmo' }], scheduled: async () => [{ scheduled_publish_time: Date.parse('2027-01-03T12:00:00Z') / 1000 }], autolog: createAutolog(desk), now: () => NOW,
    async reel(s) { drawn.push(s); return { url: 'https://x.test/media/r.mp4', frames: [Buffer.from('jpg')] }; }, async poster(o) { drawn.push(o); return { url: 'https://x.test/media/p.png', png: Buffer.from('png') }; },
  });
  return { maker, rows, asked, said, drawn, desk, published };
}

test('maker: a reel is written, drawn, reviewed and queued on a free evening; nothing is published', async () => {
  const s = makerSetup([SCRIPT, GOOD], { rows: [{ id: 1, page_id: '103941191433888', brand: 'chipmo', status: 'pending', schedule_at: new Date('2027-01-04T12:00:00Z'), caption: 'Хуучин пост', created_at: NOW }] });
  const d = await s.maker.make('reel', { brand: 'chipmo', text: 'Архив' });
  assert.equal(d.video_url, 'https://x.test/media/r.mp4');
  assert.equal(d.schedule_at.toISOString(), '2027-01-05T12:00:00.000Z', 'the 3rd is taken on Facebook, the 4th by a waiting post');
  assert.deepEqual([d.status, d.critic.score, d.critic.silent, d.critic.voice_ok], ['pending', 8, true, undefined]);
  assert.equal(s.published.length, 0);
  assert.ok(s.asked[0].user.includes('Эзэмшигчийн хүсэлт: Архив') && s.asked[0].user.includes('Хуучин пост') && s.asked[0].system.includes('Энгийн шошго 300₮'));
  assert.equal(s.asked[1].user[0].type, 'image');
  const last = (await s.desk.list()).map((x) => [x.agent, x.status]);
  assert.deepEqual(last.sort(), [['copywriter', 'done'], ['critic', 'done'], ['video', 'done']]);
  assert.deepEqual(s.said.map((x) => [x.from, x.to]), [['copywriter', 'video']]);
});

test('maker: a bad script is rewritten before drawing, a refused one is never queued', async () => {
  const s = makerSetup([{ ...SCRIPT, scenes: SCRIPT.scenes.slice(0, 2) }, SCRIPT, { ...GOOD, facts_ok: false, score: 9, fix: 'Үнэ буруу' }, SCRIPT, { ...GOOD, score: 5, fix: 'Уйтгартай' }]);
  await assert.rejects(s.maker.make('reel', { brand: 'chipmo' }), /Critic 5\/10.*Уйтгартай/);
  assert.equal(s.drawn.length, 2); assert.equal(s.rows.length, 0);
  assert.match(s.asked[1].user, /Үүнийг зас:\n3-7 үзэгдэл/); assert.match(s.asked[3].user, /Үнэ буруу/);
  assert.deepEqual((await s.desk.list()).filter((x) => x.status === 'working'), [], 'nobody is left typing');
  assert.match((await s.desk.list()).find((x) => x.agent === 'video').task, /Reel болсонгүй/);
});

test('maker: a picture with a person never passes; a poster uses a product photo of ours', async () => {
  const P = { idea: 'x', caption: 'y', template: 'offer', headline: 'C72 гар уншигч', bullets: ['Тооллого'], cta: 'DEMO', product: 'c72', subhead: '' };
  const s = makerSetup([P, { ...GOOD, people_shown: true }, P, GOOD]);
  const d = await s.maker.make('poster', { brand: 'chipmo', text: 'C72' });
  assert.deepEqual(d.image_urls, ['https://x.test/media/p.png']);
  assert.equal(s.drawn.length, 2); assert.ok(Buffer.isBuffer(s.drawn[0].image));
  await assert.rejects(s.maker.make('reel', { brand: 'entry' }), /холбогдоогүй/);
});

test('approval queue: a reel needs a checked voice, or none at all', () => {
  const d = (critic) => draftProblems({ caption: 'x', videoUrl: 'https://x.test/a.mp4', critic: { score: 8, people_mongolian: true, brand_ok: true, facts_checked: true, ...critic } });
  assert.equal(d({}).length, 1); assert.deepEqual(d({ voice_ok: true }), []); assert.deepEqual(d({ silent: true }), []);
});

test('Video Editor: a reel of its own every three days, brands in turn, not while reels pile up', () => {
  const reel = (brand, age, status = 'published') => ({ video_url: 'v', brand, status, created_at: new Date(NOW - age) });
  const next = (drafts, tasks = [], now = NOW) => nextReel({ drafts, tasks, now });
  assert.equal(next([]), 'chipmo');
  assert.equal(next([reel('chipmo', 4 * D)]), 'entry');
  assert.equal(next([reel('chipmo', 4 * D), reel('entry', 8 * D)]), 'entry');
  assert.equal(next([reel('chipmo', 2 * D)]), null);
  assert.equal(next([reel('chipmo', 5 * D, 'pending'), reel('entry', 4 * D, 'pending')]), null);
  assert.equal(next([], [{ kind: 'reel', status: 'working' }]), null);
  assert.equal(next([], [{ kind: 'reel', status: 'failed', finished_at: new Date(NOW - 2 * H) }]), null);
  assert.equal(next([], [{ kind: 'reel', status: 'failed', finished_at: new Date(NOW - 2 * D) }]), 'chipmo');
  assert.equal(next([], [], new Date('2027-01-01T15:00:00Z')), null, 'not at 23:00');
});

test('worker: does what waits one by one, tells it in the right chat, and survives a failure', () => quiet(async () => {
  const q = [{ id: 1, agent: 'video', kind: 'reel', brand: 'chipmo', text: 'А', asked_in: 'manager' }, { id: 2, agent: 'composer', kind: 'poster', brand: 'entry', text: 'Б', asked_in: 'composer' }, { id: 3, agent: 'kb', kind: 'report', text: 'В', asked_in: 'kb' }];
  const told = []; const ended = []; let at = 0; let most = 0; const ran = [];
  const w = createWorker({
    tasks: { async claim() { return q.shift() || null; }, async finish(id, v) { ended.push([id, v.status]); return true; }, async stuck() { return [{ id: 9, agent: 'video', kind: 'reel', asked_in: null }]; }, async list({ kind }) { return kind === 'note' ? [{ id: 5, agent: 'video', kind: 'note', text: 'Архив' }] : []; }, async add(x) { q.push({ id: 10, asked_in: null, ...x }); } },
    chats: { async add(x) { told.push([x.agent, x.text, x.draftId ?? null]); } }, drafts: { async list() { return []; } }, report: { async kb() { ran.push('kb'); } }, now: () => NOW,
    async make(kind, v) { at += 1; most = Math.max(most, at); await new Promise((ok) => { setTimeout(ok, 5); }); at -= 1; if (kind === 'poster') throw new Error('Critic буцаасан'); ran.push(v.text); return { id: 50, critic: { score: 8 }, label: '2027-01-05 20:00' }; },
  });
  const [a] = await Promise.all([w.kick(), w.kick()]);
  assert.equal(a, 3); assert.equal(most, 1);
  assert.deepEqual(ended, [[1, 'done'], [2, 'failed'], [3, 'done']]);
  assert.deepEqual([told[0][0], told[0][2]], ['manager', 50]); assert.match(told[0][1], /^Video Editor: Reel #50 бэлэн, Critic 8\/10/);
  assert.match(told[1][1], /Постер болсонгүй. Шалтгаан: Critic буцаасан/);
  await w.tick();
  assert.match(told[3][1], /тасарлаа/); assert.equal(ran.at(-1), 'Архив', 'the owner\'s wish is the topic of the next own reel');
  assert.deepEqual(ended.slice(3), [[5, 'done'], [10, 'done']]);
}));

test('reel script: limits are checked before anything is drawn', async () => {
  const r = { brand: 'chipmo', scenes: SCRIPT.scenes };
  assert.deepEqual(reelProblems(r), []); assert.ok(reelLength(r) > 10 && reelLength(r) < 26);
  assert.equal(reelProblems({ brand: 'entry', scenes: SCRIPT.scenes }).length, 1, 'product photos are Chipmo\'s');
  assert.ok(reelProblems({ brand: 'chipmo', scenes: [{ kind: 'text', text: 'x'.repeat(80) }] }).length >= 4);
  await assert.rejects(renderReel({ brand: 'chipmo', scenes: [] }, { dir: os.tmpdir() }), /үзэгдэл/);
});

let ffmpeg = true; try { execFileSync('ffprobe', ['-version'], { stdio: 'ignore' }); } catch { ffmpeg = false; }
test('reel: draws a vertical MP4 with sound', { skip: !ffmpeg && 'needs ffmpeg' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reel-'));
  try {
    const { file, seconds } = await renderReel({ brand: 'chipmo', scenes: [SCRIPT.scenes[0], SCRIPT.scenes[2], SCRIPT.scenes[4]] }, { dir });
    const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height', '-of', 'json', file]));
    assert.deepEqual(p.streams.map((x) => x.codec_name), ['h264', 'aac']); assert.deepEqual([p.streams[0].width, p.streams[0].height], [1080, 1920]);
    assert.ok(Math.abs(p.format.duration - seconds) < 0.2); assert.deepEqual((await fs.readdir(dir)).length, 1, 'no leftovers');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

// ---------- What the office shows
test('office: unread messages on the desk, the owner alone has the chat, words are escaped', async () => {
  const s = sampleDeps(); const o = { ...s.deps, spentToday: async () => 1 };
  const d = await buildOffice({ ...o, owner: true });
  assert.deepEqual([d.chat, d.agents.find((a) => a.key === 'video').unread, d.agents.find((a) => a.key === 'strategist').todo], [true, 1, 1]);
  assert.ok(scene(d).includes('of-mail') && agentSheet(d, 'video', 'chat').includes('id="of-say"'));
  const html = chatList(d, 'video', { messages: [{ id: 1, role: 'agent', text: '<b>x</b>', draft_id: 32, when: 'одоо' }], tasks: [{ id: 3, agent: 'composer', kind: 'poster', status: 'open', text: '<u>' }] }, '<img>');
  assert.ok(!/<b>x|<u>|<img>/.test(html)); assert.ok(html.includes('data-a="draft" data-v="32"') && html.includes('data-a="drop" data-v="3"'));
  const staff = await buildOffice({ ...o, owner: false });
  assert.equal(staff.chat, false); assert.ok(!scene(staff).includes('of-mail') && !agentSheet(staff, 'video').includes('of-tabs'));
});
