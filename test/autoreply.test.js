import test from 'node:test';
import assert from 'node:assert/strict';
import { handleEvent, COMMENT_OFFER_MARKER, PRICE_OFFER_MARKER } from '../src/bot/handler.js';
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
  const v = normalizeAutoReply({ images: ['3', '1', '99', '3'], frequencyDays: '500', keywords: 'Үнэ, demo\n,', commentButton: 'x'.repeat(40), firstMessage: false, comments: 'on' });
  assert.deepEqual(v.images, [1, 3]);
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

test('comment: off by default, then one private reply per comment and per person per post', async () => {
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
  assert.equal((await handleEvent(comment('C4', 'үнэ', 'F1', 'P_2'), d)).privateReply, true, 'same person, another post');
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
  d.store.s.settings.set(`ice_answers:${CHIPMO}`, [{ question: 'Үнэ?', text: 'Багцын үнэ ...', images: true }, { question: 'Демо?', text: '', images: false }]);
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
