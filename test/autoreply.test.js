import test from 'node:test';
import assert from 'node:assert/strict';
import { handleEvent, isCourtesy, COMMENT_OFFER_MARKER, COURTESY_COMMENT_TEXT, PRICE_OFFER_MARKER } from '../src/bot/handler.js';
import { brandForPage } from '../src/bot/brands.js';
import { extractEvents } from '../src/bot/webhook.js';
import { createSettings, normalizeAutoReply, commentMatches } from '../src/bot/settings.js';
import { memoryStore, fakeMessenger, fakeNotify, scriptedLlm } from './helpers.js';

const CHIPMO = '103941191433888';
const ENTRY = '1311047612094128';

function deps(answers, saved) {
  const store = memoryStore();
  if (saved) store.s.settings.set('auto_reply', saved);
  return {
    store, llm: scriptedLlm(answers), messenger: fakeMessenger(), notify: fakeNotify(), brandForPage,
    systemPromptFor: (b) => `prompt:${b}`, appId: 'OUR_APP', assetsDir: '/assets', settings: createSettings({ store, env: {} }),
    pauseHours: 24, maxUserMsgsPerDay: 40, maxAiCallsPerDay: 2000, historyTurns: 20,
  };
}
const comment = (id, text, from = 'F1', post = 'P_1', page = CHIPMO) => ({ type: 'comment', page_id: page, mid: `comment:${id}`, comment_id: id, post_id: post, from_id: from, text });

test('settings: defaults, cleaning and keywords', () => {
  const v = normalizeAutoReply({ attachments: ['file:7', 'bizpro:3', 'bizpro:12', 'evil:1', 'bizpro:3', '../x'], frequencyDays: '500', keywords: 'Үнэ, demo\n,', commentButton: 'x'.repeat(40), firstMessage: false, comments: 'on' });
  assert.deepEqual(v.attachments, ['file:7', 'bizpro:3'], 'order kept, bad and repeated refs dropped');
  assert.equal(v.commentAttachments.length, 11, 'comment set defaults to the 11 price images');
  assert.deepEqual(normalizeAutoReply({ images: ['3', '1'] }).attachments, ['bizpro:3', 'bizpro:1'], 'old image numbers still read');
  assert.deepEqual(normalizeAutoReply({}).attachments.length, 11);
  assert.equal(v.frequencyDays, 90);
  assert.deepEqual(v.keywords, ['Үнэ', 'demo']);
  assert.equal(v.commentButton.length, 20);
  assert.equal(v.firstMessage, false);
  assert.equal(v.comments, true);
  assert.equal(commentMatches('ҮНЭ хэд вэ', ['үнэ']), true);
  assert.equal(commentMatches('сайхан', ['үнэ']), false);
  assert.equal(commentMatches('юу ч', []), true);
});

test('webhook: feed comments become comment events; the Page own comments and edits are skipped', () => {
  const evs = extractEvents({ object: 'page', entry: [{ id: CHIPMO, changes: [
    { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'C1', post_id: 'P_1', from: { id: 'F1', name: 'Bat' }, message: ' үнэ? ' } },
    { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'C2', post_id: 'P_1', from: { id: CHIPMO }, message: 'бид' } },
    { field: 'feed', value: { item: 'comment', verb: 'edited', comment_id: 'C3', post_id: 'P_1', from: { id: 'F2' }, message: 'x' } },
    { field: 'feed', value: { item: 'reaction', verb: 'add', post_id: 'P_1', from: { id: 'F3' } } },
  ] }] });
  assert.equal(evs.length, 1);
  assert.deepEqual({ ...evs[0], ts: undefined }, { type: 'comment', page_id: CHIPMO, mid: 'comment:C1', comment_id: 'C1', post_id: 'P_1', parent_id: null, from_id: 'F1', text: 'үнэ?', ts: undefined });
});

test('comment: off by default, then one private reply per person in frequencyDays, never twice on one post', async () => {
  const off = deps([{ text: 'x' }]);
  assert.equal((await handleEvent(comment('C1', 'үнэ'), off)).skipped, 'comment replies off');
  assert.equal(off.messenger.sent.length, 0);

  const d = deps([{ text: 'x' }], { comments: true, keywords: ['үнэ'], firstMessage: true });
  assert.equal((await handleEvent(comment('C0', 'сайхан'), d)).skipped, 'no keyword');
  const r = await handleEvent(comment('C1', 'Үнэ хэд вэ'), d);
  assert.equal(r.privateReply, true);
  assert.equal(d.messenger.sent[0].type, 'private');
  assert.equal(d.messenger.sent[0].commentId, 'C1');
  assert.equal(d.messenger.sent[0].button, 'Үнийн санал авах');
  assert.equal((await handleEvent(comment('C2', 'үнэ үнэ'), d)).skipped, 'already replied', 'same person, same post');
  assert.equal((await handleEvent(comment('C3', 'үнэ', 'F2'), d)).privateReply, true, 'another person');
  assert.equal((await handleEvent(comment('C4', 'үнэ', 'F1', 'P_2'), d)).skipped, 'already replied', 'same person, another post, within the frequency');
  d.store.s.comments.filter((c) => c.fromId === 'F1').forEach((c) => { c.at = new Date(Date.now() - 8 * 24 * 3600_000); });
  assert.equal((await handleEvent(comment('C6', 'үнэ', 'F1', 'P_3'), d)).privateReply, true, 'same person, another post, after the frequency');
  assert.equal((await handleEvent(comment('C7', 'үнэ', 'F1', 'P_1'), d)).skipped, 'already replied', 'never twice on the same post');
  assert.equal((await handleEvent(comment('C5', 'үнэ', 'F9', 'P_9', ENTRY), d)).skipped, 'brand has no price offer');
  assert.ok(d.store.s.msgs.some((m) => m.text === COMMENT_OFFER_MARKER));
});

test('comment answer: the person taps the button, the bot replies and sends the chosen images once', async () => {
  const d = deps([{ text: 'Үнийн саналаа доор илгээлээ.' }, { text: 'ok' }], { comments: true, firstMessage: true, images: [2, 5] });
  await handleEvent(comment('C1', 'мэдээлэл'), d);
  const psid = 'PS-C1';
  const r = await handleEvent({ type: 'message', page_id: CHIPMO, psid, mid: 'm1', text: 'Үнийн санал авах' }, d);
  assert.equal(r.imagesSent, 2);
  const imgs = d.messenger.sent.filter((x) => x.type === 'image').map((x) => x.file);
  assert.deepEqual(imgs.map((f) => f.slice(-6)), ['02.png', '05.png']);
  await handleEvent({ type: 'message', page_id: CHIPMO, psid, mid: 'm2', text: 'Баярлалаа' }, d);
  assert.equal(d.messenger.sent.filter((x) => x.type === 'image').length, 2, 'not again within the frequency');
  assert.ok(d.store.s.msgs.some((m) => m.text === PRICE_OFFER_MARKER));
});

test('first message images can be turned off, and no images are sent when none are chosen', async () => {
  const off = deps([{ text: 'Сайн уу' }], { firstMessage: false });
  await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm1', text: 'hi' }, off);
  assert.equal(off.messenger.sent.filter((x) => x.type === 'image').length, 0);
  const none = deps([{ text: 'Сайн уу' }], { firstMessage: true, images: [] });
  await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm1', text: 'hi' }, none);
  assert.equal(none.messenger.sent.filter((x) => x.type === 'image').length, 0);
});

test('suggested question with a saved answer: sent as written with images, no AI call; empty answer falls back to AI', async () => {
  const d = deps([{ text: 'AI хариулт' }], { firstMessage: false });
  d.store.s.settings.set(`ice_answers:${CHIPMO}`, [{ question: 'Үнэ?', text: 'Багцын үнэ ...', images: true }, { question: 'Демо?', text: '', images: false }]); // saved before attachments: images:true = the 11
  const r = await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm1', text: 'Үнэ?', payload: 'ICE_1' }, d);
  assert.equal(r.fixedAnswer, 1);
  assert.equal(d.llm.calls.length, 0);
  assert.deepEqual(d.messenger.sent[0], { type: 'text', psid: 'U1', text: 'Багцын үнэ ...' });
  assert.equal(r.imagesSent, 11);
  const r2 = await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm2', text: 'Демо?', payload: 'ICE_2' }, d);
  assert.equal(r2.fixedAnswer, undefined);
  assert.equal(d.llm.calls.length, 1);
});

test('webhook keeps postback and quick-reply payloads', () => {
  const evs = extractEvents({ object: 'page', entry: [{ id: CHIPMO, messaging: [
    { sender: { id: 'U1' }, recipient: { id: CHIPMO }, timestamp: 1, postback: { mid: 'pb1', title: 'Үнэ?', payload: 'ICE_1' } },
    { sender: { id: 'U2' }, recipient: { id: CHIPMO }, timestamp: 2, message: { mid: 'm2', text: 'Үнийн санал авах', quick_reply: { payload: 'PRICE_OFFER' } } },
    { sender: { id: 'U3' }, recipient: { id: CHIPMO }, timestamp: 3, message: { mid: 'm3', text: 'hi' } },
  ] }] });
  assert.deepEqual(evs.map((e) => e.payload), ['ICE_1', 'PRICE_OFFER', undefined]);
});


test('uploaded files go out with a fixed answer, in the chosen order; a deleted file is skipped', async () => {
  const d = deps([{ text: 'AI' }], { firstMessage: false });
  d.store.s.files.push({ id: 7, name: 'catalog.pdf', mime: 'application/pdf', kind: 'file', data: Buffer.from('%PDF-1') });
  d.store.s.settings.set(`ice_answers:${CHIPMO}`, [{ question: 'Каталог?', text: 'Каталогоо илгээлээ.', attachments: ['file:7', 'bizpro:2', 'file:99'] }]);
  const r = await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm1', text: 'Каталог?', payload: 'ICE_1' }, d);
  assert.equal(r.imagesSent, 2);
  assert.deepEqual(d.messenger.sent.map((s) => s.type), ['text', 'file', 'image']);
  assert.equal(d.messenger.sent[1].name, 'catalog.pdf');
  assert.match(d.messenger.sent[2].file, /chipmo-une-sanal-02\.png$/);
});

test('a comment answer gets the comment attachment set, a new chat gets the first-message set', async () => {
  const d = deps([{ text: 'Сайн уу' }, { text: 'Үнийн санал доор' }, { text: 'ok' }], { firstMessage: true, comments: true, attachments: ['bizpro:1'], commentAttachments: ['bizpro:5', 'bizpro:6'] });
  await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'NEW', mid: 'n1', text: 'Сайн уу' }, d);
  assert.deepEqual(d.messenger.sent.filter((s) => s.type === 'image').map((s) => s.file.slice(-6)), ['01.png']);
  await handleEvent(comment('c9', 'үнэ'), d);
  await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'PS-c9', mid: 'x1', text: 'Үнийн санал', payload: 'PRICE_OFFER' }, d);
  assert.deepEqual(d.messenger.sent.filter((s) => s.type === 'image' && s.psid === 'PS-c9').map((s) => s.file.slice(-6)), ['05.png', '06.png']);
});

// ---------- Thanks and good wishes ----------
test('isCourtesy: thanks and wishes only; anything asked or wanted stays on the normal path', () => {
  for (const s of ['баярлалаа.', 'Ажил нь улам өргөжин тэлэг.', 'Баяр хүргэе!', 'Шинэ оны мэнд хүргэе', 'Танай хамт олонд амжилт хүсье', 'Үнэхээр сайхан байна, баярлалаа', 'Thank you!', 'bayarlalaa', 'Talarhaj baina, bayarlalaa', 'Happy New Year', 'Та бүхэнд талархаж байна']) assert.equal(isCourtesy(s), true, s);
  for (const s of ['', 'Сайн байна уу', 'Баярлалаа, үнэ хэд вэ?', 'баярлалаа. Демо үзье', 'Баярлалаа, 99112233', 'Баярлалаа, үнийн санал явуулаарай', 'тийм, баярлалаа', 'Амжилт! Багц авъя', 'thanks, what is the price', 'Үнийн санал', 'Үнэ', 'сайхан цамц байна', 'Баярлалаа, стандарт нь юу вэ']) assert.equal(isCourtesy(s), false, s);
});

test('a first message that only thanks gets a reply without images or a lead; a later price question still gets them', async () => {
  const d = deps([
    { text: 'Танд ч бас баярлалаа!', actions: [{ name: 'send_price_offer', input: {} }, { name: 'save_lead', input: { phone: '99' } }] },
    { text: 'Доор илгээлээ.', actions: [{ name: 'send_price_offer', input: {} }] },
  ], { comments: true, firstMessage: true });
  const r = await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm1', text: 'баярлалаа.' }, d);
  assert.equal(r.replied, true);
  assert.deepEqual(d.messenger.sent.map((s) => s.type), ['text']);
  assert.equal(d.store.s.leads.length, 0);
  await handleEvent({ type: 'message', page_id: CHIPMO, psid: 'U1', mid: 'm2', text: 'Үнэ хэд вэ?' }, d);
  assert.equal(d.messenger.sent.filter((s) => s.type === 'image').length, 11);
});

test('a well-wishing comment gets one polite reply without the offer; the same person asking later gets the offer', async () => {
  const d = deps([{ text: 'x' }], { comments: true, firstMessage: true });
  const r = await handleEvent(comment('C1', 'Ажил нь улам өргөжин тэлэг.'), d);
  assert.equal(r.courtesy, true);
  assert.deepEqual([d.messenger.sent[0].text, d.messenger.sent[0].button], [COURTESY_COMMENT_TEXT, null]);
  assert.ok(!d.store.s.msgs.some((m) => m.text === COMMENT_OFFER_MARKER));
  assert.equal((await handleEvent(comment('C2', 'Баярлалаа', 'F1', 'P_2'), d)).skipped, 'already thanked');
  const offer = await handleEvent(comment('C3', 'Үнэ хэд вэ', 'F1', 'P_1'), d);
  assert.equal(offer.privateReply, true);
  assert.ok(d.messenger.sent[1].button);
  assert.equal((await handleEvent(comment('C4', 'Амжилт хүсье', 'F1', 'P_3'), d)).skipped, 'already replied', 'no second message within the limit');
});
