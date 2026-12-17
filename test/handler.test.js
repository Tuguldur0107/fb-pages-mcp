import test from 'node:test';
import assert from 'node:assert/strict';
import { handleEvent, HANDOFF_TEXT, PRICE_OFFER_MARKER, toHistory } from '../src/bot/handler.js';
import { brandForPage } from '../src/bot/brands.js';
import { memoryStore, fakeMessenger, fakeNotify, scriptedLlm } from './helpers.js';

const CHIPMO = '103941191433888';
const ENTRY = '1311047612094128';

function deps(answers, extra = {}) {
  return {
    store: memoryStore(), llm: scriptedLlm(answers), messenger: fakeMessenger(), notify: fakeNotify(),
    brandForPage, systemPromptFor: (b) => `prompt:${b}`, appId: 'OUR_APP', assetsDir: '/assets',
    pauseHours: 24, maxUserMsgsPerDay: 40, maxAiCallsPerDay: 2000, historyTurns: 20, ...extra,
  };
}
const msg = (mid, text, page = CHIPMO, psid = 'U1') => ({ type: 'message', page_id: page, psid, mid, text });

test('answers a message and uses the brand prompt for the page', async () => {
  const d = deps([{ text: 'Сайн байна уу!' }]);
  const r = await handleEvent(msg('m1', 'Сайн уу'), d);
  assert.equal(r.replied, true);
  assert.deepEqual(d.messenger.sent, [{ type: 'text', psid: 'U1', text: 'Сайн байна уу!' }]);
  assert.equal(d.llm.calls[0].system, 'prompt:chipmo');
  await handleEvent(msg('m2', 'Hi', ENTRY), d);
  assert.equal(d.llm.calls[1].system, 'prompt:entry');
});

test('duplicate mid is ignored (idempotency)', async () => {
  const d = deps([{ text: 'ok' }]);
  await handleEvent(msg('m1', 'a'), d);
  const r = await handleEvent(msg('m1', 'a'), d);
  assert.equal(r.skipped, 'duplicate');
  assert.equal(d.llm.calls.length, 1);
});

test('unknown page is skipped', async () => {
  const d = deps([{ text: 'x' }]);
  assert.equal((await handleEvent(msg('m1', 'a', '999'), d)).skipped, 'unknown page');
});

test('handoff pauses the chat for 24h, notifies, and falls back to the handoff text', async () => {
  const d = deps([{ text: '', actions: [{ name: 'handoff_to_human', input: { reason: 'гомдол' } }] }, { text: 'should not send' }]);
  await handleEvent(msg('m1', 'Төхөөрөмж эвдэрсэн'), d);
  assert.equal(d.messenger.sent[0].text, HANDOFF_TEXT);
  const c = d.store.s.convs[0];
  assert.equal(c.status, 'human');
  assert.ok(new Date(c.paused_until) - Date.now() > 23 * 3600_000);
  assert.match(d.notify.notes[0], /Хүн хэрэгтэй/);
  const r = await handleEvent(msg('m2', 'Хэзээ ирэх вэ?'), d);
  assert.equal(r.skipped, 'paused');
  assert.equal(d.llm.calls.length, 1);
});

test('pause expires: bot answers again after paused_until', async () => {
  let t = Date.now();
  const d = deps([{ text: '', actions: [{ name: 'handoff_to_human', input: { reason: 'x' } }] }, { text: 'Буцаад ирлээ' }], { now: () => new Date(t) });
  await handleEvent(msg('m1', 'a'), d);
  t += 25 * 3600_000;
  const r = await handleEvent(msg('m2', 'b'), d);
  assert.equal(r.replied, true);
  assert.equal(d.store.s.convs[0].status, 'bot');
});

test('staff echo (other app id) pauses the bot; our own echo is ignored', async () => {
  const d = deps([{ text: 'x' }]);
  let r = await handleEvent({ type: 'echo', page_id: CHIPMO, psid: 'U1', mid: 'echo:a', app_id: 'OUR_APP', text: 'bot text' }, d);
  assert.equal(r.skipped, 'own echo');
  r = await handleEvent({ type: 'echo', page_id: CHIPMO, psid: 'U1', mid: 'echo:b', app_id: 263902037430900, text: 'Сайн байна уу, Сүхбат байна' }, d);
  assert.equal(r.paused, 'staff replied');
  assert.equal(d.store.s.convs[0].status, 'human');
  assert.equal((await handleEvent(msg('m1', 'За'), d)).skipped, 'paused');
  assert.equal(d.llm.calls.length, 0);
});

test('save_lead stores the lead and notifies', async () => {
  const d = deps([{ text: 'Баярлалаа, ажилтан холбогдоно.', actions: [{ name: 'save_lead', input: { name: 'Бат', phone: '99112233', company: 'ABC', need: 'DEMO' } }] }]);
  await handleEvent(msg('m1', 'DEMO, 99112233, ABC ХХК'), d);
  assert.deepEqual(d.store.s.leads[0], { pageId: CHIPMO, psid: 'U1', brand: 'chipmo', name: 'Бат', phone: '99112233', company: 'ABC', need: 'DEMO' });
  assert.match(d.notify.notes[0], /Шинэ лид/);
});

test('send_price_offer sends all 11 images once per week, only for chipmo', async () => {
  const d = deps([{ text: 'Үнийн саналыг доор илгээлээ.', actions: [{ name: 'send_price_offer', input: {} }] }]);
  const r = await handleEvent(msg('m1', 'Үнэ хэд вэ?'), d);
  assert.equal(r.imagesSent, 11);
  const imgs = d.messenger.sent.filter((x) => x.type === 'image');
  assert.equal(imgs.length, 11);
  assert.match(imgs[0].file, /chipmo-une-sanal-01\.png$/);
  assert.match(imgs[10].file, /chipmo-une-sanal-11\.png$/);
  assert.equal(d.messenger.sent[0].type, 'text');
  await handleEvent(msg('m2', 'Дахиад явуулаач'), d);
  assert.equal(d.messenger.sent.filter((x) => x.type === 'image').length, 11);
  assert.ok(d.store.s.msgs.some((m) => m.text === PRICE_OFFER_MARKER));
  const e = deps([{ text: 'x', actions: [{ name: 'send_price_offer', input: {} }] }]);
  await handleEvent(msg('m1', 'Үнэ', ENTRY), e);
  assert.equal(e.messenger.sent.filter((x) => x.type === 'image').length, 0);
});

test('per-user daily cap stops replies', async () => {
  const d = deps([{ text: 'ok' }], { maxUserMsgsPerDay: 2 });
  for (let i = 1; i <= 3; i++) await handleEvent(msg(`m${i}`, 'a'), d);
  assert.equal(d.llm.calls.length, 2);
});

test('history: staff shown as assistant with a label, price-offer marker kept', () => {
  const h = toHistory([
    { role: 'user', text: 'a' }, { role: 'staff', text: 'b' }, { role: 'system', text: PRICE_OFFER_MARKER },
  ]);
  assert.deepEqual(h, [{ role: 'user', text: 'a' }, { role: 'assistant', text: '[Ажилтан] b' }, { role: 'assistant', text: PRICE_OFFER_MARKER }]);
});

test('autoPriceOffer: first message of a new chipmo chat gets the 11 images, later ones do not', async () => {
  const d = deps([{ text: 'Сайн байна уу!' }, { text: 'ok' }], { autoPriceOffer: true });
  const r = await handleEvent(msg('m1', 'hi'), d);
  assert.equal(r.imagesSent, 11);
  assert.match(d.llm.calls[0].system, /анхны мессеж/);
  assert.equal(d.messenger.sent[0].type, 'text');
  await handleEvent(msg('m2', 'Баярлалаа'), d);
  assert.equal(d.messenger.sent.filter((x) => x.type === 'image').length, 11);
  assert.equal(d.llm.calls[1].system, 'prompt:chipmo');
  const e = deps([{ text: 'Hi' }], { autoPriceOffer: true });
  await handleEvent(msg('m1', 'hi', ENTRY), e);
  assert.equal(e.messenger.sent.filter((x) => x.type === 'image').length, 0);
  assert.equal(e.llm.calls[0].system, 'prompt:entry');
});

test('daily cost cap: no AI call, customer told a manager will answer, chat handed to staff, one alert per day', async () => {
  const d = deps([{ text: 'should not be used' }], { dailyCostUsd: 1 });
  const conv = await d.store.conversation(CHIPMO, 'OLD', 'chipmo');
  // $2 spent earlier today on Sonnet (100k in = $0.20, 180k out = $1.80)
  await d.store.addMessage(conv.id, 'assistant', 'x', { model: 'claude-sonnet-5-5', inputTokens: 100_000, outputTokens: 180_000 });
  const r = await handleEvent(msg('m1', 'Сайн уу'), d);
  assert.equal(r.skipped, 'ai daily cap');
  assert.equal(d.llm.calls.length, 0);
  assert.deepEqual(d.messenger.sent, [{ type: 'text', psid: 'U1', text: HANDOFF_TEXT }]);
  assert.equal(d.store.s.convs.find((c) => c.psid === 'U1').status, 'human');
  await handleEvent(msg('m2', 'Hi', CHIPMO, 'U2'), d);
  assert.equal(d.notify.notes.filter((n) => /зардлын хязгаар/.test(n) && /⚠️/.test(n)).length, 1, 'cap alert once per day');
  assert.equal(d.store.s.events.filter((e) => e.kind === 'cap').length, 2);
});

test('unknown questions and handoffs are recorded for the dashboard', async () => {
  const d = deps([{ text: 'Энэ талаар мэдээлэл алга, менежер холбогдоно.', actions: [
    { name: 'note_unknown_question', input: { question: 'Ажлын цаг?', missing: 'Ажлын цагийн мэдээлэл' } },
    { name: 'handoff_to_human', input: { reason: 'мэдэхгүй асуулт' } }] }]);
  await handleEvent(msg('m1', 'Та нар хэдэн цагт ажилладаг вэ?'), d);
  const ev = d.store.s.events.map((e) => [e.kind, e.question, e.detail]);
  assert.deepEqual(ev, [['unknown', 'Ажлын цаг?', 'Ажлын цагийн мэдээлэл'], ['handoff', 'Та нар хэдэн цагт ажилладаг вэ?', 'мэдэхгүй асуулт']]);
});
