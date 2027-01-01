import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { impliedTopics, IMAGE_TOPICS, pickTopics, topicPath } from '../src/bot/topics.js';
import { handleEvent, stripRecords, HANDOFF_TEXT, PRICE_OFFER_MARKER, STAFF_ALERT_MARKER, isGreeting, isOfferRequest, promisesStaff, toHistory } from '../src/bot/handler.js';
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

test('handoff alert links to the chat on the dashboard', async () => {
  const d = deps([{ text: '', actions: [{ name: 'handoff_to_human', input: { reason: 'x' } }] }], { adminUrl: 'https://dash.example' });
  await handleEvent(msg('m1', 'Хүнтэй ярья'), d);
  const note = d.notify.notes.find((n) => n.includes('Хүн хэрэгтэй'));
  assert.ok(note.includes(`https://dash.example/admin/c/${d.store.s.convs[0].id}\n`));
  assert.ok(!note.includes('Page Inbox'));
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
  // Asked again within the week: the set is not repeated, only the comparison page goes.
  await handleEvent(msg('m2', 'Дахиад явуулаач'), d);
  const again = d.messenger.sent.filter((x) => x.type === 'image').slice(11);
  assert.equal(again.length, 1);
  assert.match(again[0].file, /chipmo-une-sanal-11\.png$/);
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

const ago = (days) => new Date(Date.now() - days * 24 * 3600_000);
async function oldChat(d, days, psid = 'U1') {
  const c = await d.store.conversation(CHIPMO, psid, 'chipmo');
  await d.store.addMessage(c.id, 'user', 'Үнийн санал авах', { mid: `old-${psid}` });
  await d.store.addMessage(c.id, 'assistant', 'Үнийн саналыг доор илгээлээ.');
  await d.store.addMessage(c.id, 'system', PRICE_OFFER_MARKER);
  for (const m of d.store.s.msgs) m.created_at = ago(days);
}
const images = (d) => d.messenger.sent.filter((x) => x.type === 'image').length;

test('price offer: the menu button sends the images again once the limit has passed, not before', async () => {
  const d = deps([{ text: 'Доор илгээлээ.' }]);
  await oldChat(d, 15);
  const r = await handleEvent(msg('m1', 'Үнийн санал'), d);
  assert.equal(r.imagesSent, 11);
  assert.ok(!/анхны мессеж/.test(d.llm.calls[0].system));
  await handleEvent(msg('m2', 'Үнийн санал'), d);
  assert.equal(images(d), 11, 'second press inside the limit sends nothing');
  const e = deps([{ text: 'ok' }]);
  await oldChat(e, 3);
  await handleEvent(msg('m1', 'Үнийн санал'), e);
  assert.equal(images(e), 0);
});

test('price offer: after the limit the model is told it may send again', async () => {
  const d = deps([{ text: 'ok', actions: [{ name: 'send_price_offer', input: {} }] }]);
  await oldChat(d, 15);
  await handleEvent(msg('m1', 'Жижиг дэлгүүрт хэд болох вэ?'), d);
  assert.match(d.llm.calls[0].system, /дахин илгээж болно/);
  assert.equal(images(d), 11);
  const e = deps([{ text: 'ok' }]);
  await oldChat(e, 3);
  await handleEvent(msg('m1', 'Жижиг дэлгүүрт хэд болох вэ?'), e);
  assert.ok(!/дахин илгээж болно/.test(e.llm.calls[0].system));
});

test('a greeting after a break never creates a lead, and the model is told about the break', async () => {
  const lead = { name: 'save_lead', input: { phone: '8803 2713', company: 'abc llc', need: 'Үнийн санал' } };
  const d = deps([{ text: 'Сайн байна уу! Танд юугаар туслах вэ?', actions: [lead] }]);
  await oldChat(d, 15);
  await d.store.saveLead({ pageId: CHIPMO, psid: 'U1', brand: 'chipmo', phone: '88032713', company: 'abc llc', need: 'Үнийн санал' });
  await handleEvent(msg('m1', 'Сайн байна уу'), d);
  assert.equal(d.store.s.leads.length, 1);
  assert.equal(d.notify.notes.length, 0);
  assert.match(d.llm.calls[0].system, /15 хоногийн дараа/);
});

test('the same person asking again extends the open lead; another phone or a closed lead makes a new one', async () => {
  const say = (need, phone) => ({ text: 'Баярлалаа.', actions: [{ name: 'save_lead', input: { need, phone } }] });
  const d = deps([say('Үнийн санал', '88032713'), say('DEMO', '+976 8803-2713'), say('DEMO'), say('Гэрээ', '99112233'), say('Шинэ захиалга', '99112233')]);
  await handleEvent(msg('m1', 'Үнийн санал хэрэгтэй, 88032713'), d);
  await handleEvent(msg('m2', 'DEMO'), d);
  await handleEvent(msg('m3', 'DEMO авъя'), d);
  assert.equal(d.store.s.leads.length, 1);
  assert.equal(d.store.s.leads[0].need, 'Үнийн санал; DEMO');
  assert.match(d.notify.notes[1], /Өмнөх лид дахин бичлээ/);
  await handleEvent(msg('m4', 'Гэрээ хийе, 99112233'), d);
  assert.equal(d.store.s.leads.length, 2);
  for (const l of d.store.s.leads) l.status = 'won';
  await handleEvent(msg('m5', 'Дахиад захиалъя, 99112233'), d);
  assert.equal(d.store.s.leads.length, 3);
});

test('a promised staff answer without a hand-off alerts staff once a day and keeps the bot on', async () => {
  const d = deps([{ text: 'Хаягийн талаарх мэдээллийг ажилтан танд хэлэх болно.' }]);
  const r = await handleEvent(msg('m1', 'Хаяг чинь хаана вэ?'), d);
  assert.equal(r.staffAlerted, true);
  await handleEvent(msg('m2', 'Хаяг?'), d);
  assert.equal(d.notify.notes.length, 1);
  assert.match(d.notify.notes[0], /Хаяг чинь хаана вэ/);
  assert.equal(d.store.s.convs[0].status, 'bot');
  assert.ok(d.store.s.msgs.some((m) => m.text === STAFF_ALERT_MARKER));
});

test('text checks: greeting, offer request, staff promise', () => {
  for (const t of ['Сайн байна уу', 'сайн уу?', 'Сайн байна уу та', 'sn bn uu', 'sain bna uu', 'Hi!', 'Өдрийн мэнд', 'байна уу']) assert.ok(isGreeting(t), t);
  for (const t of ['Сайн байна уу, үнэ хэд вэ?', 'Сайн байна уу DEMO', 'Сайн байна уу 88032713', 'DEMO', 'Сайн']) assert.equal(isGreeting(t), t === 'Сайн', t);
  for (const t of ['Үнийн санал', 'Үнийн санал авах', 'үнийн санал өгөөч.']) assert.ok(isOfferRequest(t), t);
  for (const t of ['Үнийн санал хэзээ ирэх вэ?', 'Үнэ']) assert.ok(!isOfferRequest(t), t);
  for (const t of ['Менежер удахгүй холбогдоно.', 'Тийм. Эсвэл ажилтан танд хэлэх болно.', 'Албан ёсны саналыг менежер утсаар холбогдож гаргана.']) assert.ok(promisesStaff(t), t);
  for (const t of ['Утасны дугаараа үлдээвэл менежер холбогдоно.', 'Нэр, утсаа үлдээгээрэй, менежер холбогдож цаг тохирно.', 'Эцсийн үнийг барааны тоогоор ажилтан гаргана.', 'Хэрэв хүсэж байгаа бол ажилтан холбогдоно.']) assert.ok(!promisesStaff(t), t);
});

// ---------- Images by topic ----------
test('send_images sends only the asked page, also after the full offer, and records it', async () => {
  const d = deps([
    { text: 'Үнийн санал доор байна.', actions: [{ name: 'send_price_offer', input: {} }] },
    { text: 'Стандарт багц 10,570,000₮.', actions: [{ name: 'send_images', input: { topics: ['package_standard'] } }] },
  ]);
  await handleEvent(msg('m1', 'Үнэ хэд вэ?'), d);
  assert.equal(d.messenger.sent.filter((s) => s.type === 'image').length, 11);
  const r = await handleEvent(msg('m2', 'Стандарт багцад юу орсон бэ?'), d);
  assert.deepEqual(r.topicsSent, ['package_standard']);
  const images = d.messenger.sent.filter((s) => s.type === 'image');
  assert.equal(images.length, 12);
  assert.match(images.at(-1).file, /bizpro\/chipmo-une-sanal-09\.png$/);
  assert.ok(d.store.s.msgs.some((m) => m.role === 'system' && m.text === '[Зураг илгээсэн: Стандарт багц]'));
});

test('a page already in the full offer is not sent twice; the customers image still goes', async () => {
  const d = deps([{ text: 'x', actions: [{ name: 'send_price_offer', input: {} }, { name: 'send_images', input: { topics: ['package_full', 'customers'] } }] }]);
  const r = await handleEvent(msg('m1', 'Үнэ, харилцагчид?'), d);
  assert.deepEqual(r.topicsSent, ['customers']);
  assert.equal(d.messenger.sent.filter((s) => s.type === 'image').length, 12);
});

test('the full offer asked again within the limit sends the comparison page instead of nothing', async () => {
  const d = deps([{ text: 'Доор илгээлээ.', actions: [{ name: 'send_price_offer', input: {} }] }]);
  await handleEvent(msg('m1', 'Үнэ?'), d);
  const r = await handleEvent(msg('m2', 'Багцын зургаа дахиад явуулаач'), d);
  assert.deepEqual(r.topicsSent, ['package_compare']);
  assert.equal(d.messenger.sent.filter((s) => s.type === 'image').length, 12);
});

test('an image the model forgot is added once a day: partner list, customer list, named package', async () => {
  const partners = 'Хамтрагчид: SmartERP, Odoo ERP, SAP.';
  const d = deps([{ text: partners }, { text: partners }, { text: 'Стандарт багц 10,570,000₮.' }, { text: 'SAP-тай холбогдоно.' }]);
  assert.deepEqual((await handleEvent(msg('m1', 'Хэнтэй хамтардаг вэ?'), d)).topicsSent, ['software']);
  assert.equal((await handleEvent(msg('m2', 'Хамтрагчаа дахиад хэлээч'), d)).topicsSent, undefined);
  assert.deepEqual((await handleEvent(msg('m3', 'стандарт багц юу вэ?'), d)).topicsSent, ['package_standard']);
  assert.equal((await handleEvent(msg('m4', 'SAP?'), d)).topicsSent, undefined);
  assert.deepEqual(impliedTopics('Харилцагчид?', 'BTF, Noyon, Mobicom'), ['customers']);
  const e = deps([{ text: partners }]);
  await handleEvent(msg('m1', 'a', ENTRY), e);
  assert.equal(e.messenger.sent.filter((s) => s.type === 'image').length, 0);
});

test('unknown topics are dropped, at most 4 go out, and Entry never sends Chipmo images', async () => {
  const actions = [{ name: 'send_images', input: { topics: ['toString', 'tags', 'tags', 'printers', 'handhelds', 'software', 'customers'] } }];
  assert.deepEqual(pickTopics(actions), ['tags', 'printers', 'handhelds', 'software']);
  assert.deepEqual(pickTopics([{ name: 'send_images', input: {} }]), []);
  const d = deps([{ text: 'x', actions }]);
  await handleEvent(msg('m1', 'a', ENTRY), d);
  assert.equal(d.messenger.sent.filter((s) => s.type === 'image').length, 0);
});

test('every topic points to an existing image', () => {
  for (const k of Object.keys(IMAGE_TOPICS)) assert.ok(existsSync(topicPath('assets', k)), k);
});

test('a failed topic image alerts staff and is not recorded as sent', async () => {
  const d = deps([{ text: 'x', actions: [{ name: 'send_images', input: { topics: ['tags'] } }] }]);
  d.messenger.sendImageFile = async () => { throw new Error('boom'); };
  await handleEvent(msg('m1', 'Шошго?'), d);
  assert.match(d.notify.notes[0], /Зураг илгээж чадсангүй/);
  assert.ok(!d.store.s.msgs.some((m) => m.text.startsWith('[Зураг илгээсэн')));
});

test('system records copied by the model never reach the customer', async () => {
  assert.equal(stripRecords('Сайн байна уу\n[Зураг илгээсэн: Эхлэл багц]'), 'Сайн байна уу');
  assert.equal(stripRecords('[Захиалга] хэвээр'), '[Захиалга] хэвээр');
  const d = deps([{ text: 'Энд байна. [Үнийн саналын 11 зураг илгээсэн]' }]);
  await handleEvent(msg('m1', 'a'), d);
  assert.equal(d.messenger.sent[0].text, 'Энд байна.');
});
