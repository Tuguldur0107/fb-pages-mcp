import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/bot/notify.js';

function fakeTelegram(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const method = url.split('/').pop();
    const body = JSON.parse(init.body || '{}');
    calls.push([method, body]);
    const [status, data] = handler(method, body);
    return { ok: status === 200, status, json: async () => data };
  };
  return { calls, fetchImpl };
}

test('notify: off without settings, sends when set', async () => {
  assert.equal(await createNotifier({ token: '', chatId: '' }).send('x'), false);
  const t = fakeTelegram(() => [200, { ok: true }]);
  const n = createNotifier({ token: 'T', chatId: '-1', fetchImpl: t.fetchImpl });
  assert.equal(await n.send('hello'), true);
  assert.deepEqual(t.calls[0], ['sendMessage', { chat_id: '-1', text: 'hello', disable_web_page_preview: true }]);
  assert.equal(n.lastResult().ok, true);
});

test('notify: a group that became a supergroup is followed to its new id', async () => {
  const t = fakeTelegram((m, b) => (b.chat_id === '-5516160635'
    ? [400, { ok: false, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1005516160635 } }]
    : [200, { ok: true }]));
  const n = createNotifier({ token: 'T', chatId: '-5516160635', fetchImpl: t.fetchImpl });
  assert.equal(await n.send('x'), true);
  assert.equal(n.chatId(), '-1005516160635');
  await n.send('y');
  assert.equal(t.calls.at(-1)[1].chat_id, '-1005516160635');
});

test('notify: diagnose explains "chat not found"', async () => {
  const t = fakeTelegram((m) => (m === 'getMe' ? [200, { ok: true, result: { username: 'ChipmoBot' } }] : [400, { ok: false, description: 'Bad Request: chat not found' }]));
  const n = createNotifier({ token: 'T', chatId: '-5516160635', fetchImpl: t.fetchImpl });
  const d = await n.diagnose();
  assert.equal(d.bot, '@ChipmoBot');
  assert.equal(d.error, 'Bad Request: chat not found');
  assert.match(d.hint, /группт нэмэгдээгүй/);
  const ok = fakeTelegram((m) => (m === 'getMe' ? [200, { ok: true, result: { username: 'ChipmoBot' } }] : [200, { ok: true, result: { title: 'Chipmo sales', type: 'supergroup' } }]));
  assert.deepEqual((await createNotifier({ token: 'T', chatId: '-100', fetchImpl: ok.fetchImpl }).diagnose()).chat, { title: 'Chipmo sales', type: 'supergroup' });
});

test('notify: a picture with a button, and plain text with the link when Telegram refuses', async () => {
  const extra = { photo: 'https://x.example/a.png', button: { text: 'Постыг нээх', url: 'https://dash.example/admin/approvals?post=1' } };
  const ok = fakeTelegram(() => [200, { ok: true }]);
  assert.equal(await createNotifier({ token: 'T', chatId: '-1', fetchImpl: ok.fetchImpl }).send('Пост', extra), true);
  assert.equal(ok.calls.length, 1);
  assert.deepEqual(ok.calls[0], ['sendPhoto', { chat_id: '-1', photo: extra.photo, caption: 'Пост', reply_markup: { inline_keyboard: [[extra.button]] } }]);

  const big = fakeTelegram((m) => (m === 'sendPhoto' ? [400, { ok: false, description: 'Bad Request: failed to get HTTP URL content' }] : [200, { ok: true }]));
  assert.equal(await createNotifier({ token: 'T', chatId: '-1', fetchImpl: big.fetchImpl }).send('Пост', extra), true);
  assert.deepEqual(big.calls.map((c) => c[0]), ['sendPhoto', 'sendMessage']);
  assert.ok(big.calls[1][1].reply_markup);

  const strict = fakeTelegram((m, b) => (b.reply_markup ? [400, { ok: false, description: 'Bad Request: BUTTON_URL_INVALID' }] : [200, { ok: true }]));
  assert.equal(await createNotifier({ token: 'T', chatId: '-1', fetchImpl: strict.fetchImpl }).send('Пост', extra), true);
  assert.match(strict.calls.at(-1)[1].text, /post=1$/, 'the link is still there');
});
