import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { verifySignature, extractEvents, createWebhookRouter } from '../src/bot/webhook.js';

const SECRET = 'app-secret';
const sign = (raw) => 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');

test('signature: valid passes, tampered or missing fails', () => {
  const raw = Buffer.from('{"a":1}');
  assert.equal(verifySignature(raw, sign(raw), SECRET), true);
  assert.equal(verifySignature(Buffer.from('{"a":2}'), sign(raw), SECRET), false);
  assert.equal(verifySignature(raw, undefined, SECRET), false);
  assert.equal(verifySignature(raw, sign(raw), ''), false);
});

test('extractEvents: messages, postbacks, echoes; drops stickers, reads and page-sent', () => {
  const body = { object: 'page', entry: [{ id: 'P1', messaging: [
    { sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: 1, message: { mid: 'm1', text: ' Сайн уу ' } },
    { sender: { id: 'U1' }, recipient: { id: 'P1' }, message: { mid: 'm2', sticker_id: 369239263222822 } },
    { sender: { id: 'U1' }, recipient: { id: 'P1' }, message: { mid: 'm3', attachments: [{ type: 'image' }] } },
    { sender: { id: 'U1' }, recipient: { id: 'P1' }, postback: { mid: 'pb1', title: 'Үнэ' } },
    { sender: { id: 'P1' }, recipient: { id: 'U1' }, message: { mid: 'e1', is_echo: true, app_id: 42, text: 'staff' } },
    { sender: { id: 'U1' }, recipient: { id: 'P1' }, read: { watermark: 1 } },
  ] }] };
  const ev = extractEvents(body);
  assert.deepEqual(ev.map((e) => [e.type, e.mid, e.psid]), [
    ['message', 'm1', 'U1'], ['message', 'm3', 'U1'], ['message', 'pb1', 'U1'], ['echo', 'echo:e1', 'U1'],
  ]);
  assert.equal(ev[0].text, 'Сайн уу');
  assert.equal(extractEvents({ object: 'instagram' }).length, 0);
});

function startApp(enqueue, kick) {
  const app = express();
  app.use(createWebhookRouter({ verifyToken: 'vt', appSecret: SECRET, enqueue, kick }));
  return new Promise((r) => { const srv = app.listen(0, () => r(srv)); });
}

test('HTTP: verify handshake, bad signature 401, good one 200 + queued once (mid dedupe)', async () => {
  const queued = new Map();
  let kicks = 0;
  const srv = await startApp(async (pageId, ev) => { if (queued.has(ev.mid)) return false; queued.set(ev.mid, ev); return true; }, () => kicks++);
  const base = `http://127.0.0.1:${srv.address().port}/webhooks/messenger`;
  try {
    let r = await fetch(`${base}?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123`);
    assert.equal(r.status, 200); assert.equal(await r.text(), '123');
    r = await fetch(`${base}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`);
    assert.equal(r.status, 403);
    const raw = JSON.stringify({ object: 'page', entry: [{ id: 'P1', messaging: [{ sender: { id: 'U1' }, recipient: { id: 'P1' }, message: { mid: 'm1', text: 'hi' } }] }] });
    r = await fetch(base, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' } });
    assert.equal(r.status, 401);
    for (let i = 0; i < 2; i++) {
      r = await fetch(base, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw) } });
      assert.equal(r.status, 200);
    }
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(queued.size, 1);
    assert.equal(kicks, 1);
  } finally { srv.close(); }
});

test('messenger diagnose and ice breakers call the right Graph endpoints', async () => {
  const { createMessenger } = await import('../src/bot/messenger.js');
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body });
    if (String(url).includes('subscribed_apps')) return new Response(JSON.stringify({ data: [{ id: '1', name: 'Other bot', subscribed_fields: ['messages'] }] }));
    return new Response(JSON.stringify({ data: [{ ice_breakers: [] }], result: 'success' }));
  };
  const m = createMessenger({ graphVersion: 'v99.0', getPageToken: async () => 'TOKEN', store: {}, fetchImpl });
  const d = await m.diagnose('P1');
  assert.deepEqual(d.subscribed_apps, [{ id: '1', name: 'Other bot', fields: ['messages'] }]);
  await m.setIceBreakers('P1', ['Үнэ хэд вэ?']);
  const post = calls.find((c) => c.method === 'POST');
  assert.match(post.url, /me\/messenger_profile/);
  assert.equal(JSON.parse(post.body).ice_breakers[0].call_to_actions[0].question, 'Үнэ хэд вэ?');
  await m.setIceBreakers('P1', []);
  const del = calls.find((c) => c.method === 'DELETE');
  assert.deepEqual(JSON.parse(del.body), { fields: ['ice_breakers'] });
});

test('recentThreads reads conversations and thread owners', async () => {
  const { createMessenger } = await import('../src/bot/messenger.js');
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname.endsWith('/conversations')) {
      return new Response(JSON.stringify({ data: [{ updated_time: 'T', participants: { data: [{ id: '555', name: 'Bat' }, { id: 'P1', name: 'Page' }] } }] }));
    }
    if (u.pathname.endsWith('/me/thread_owner')) {
      assert.equal(u.searchParams.get('recipient'), '555');
      return new Response(JSON.stringify({ data: [{ thread_owner: { app_id: 42 } }] }));
    }
    return new Response('{}', { status: 404 });
  };
  const m = createMessenger({ graphVersion: 'v99.0', getPageToken: async () => 'tok', store: {}, fetchImpl });
  const threads = await m.recentThreads('P1', 1);
  assert.deepEqual(threads, [{ updated_time: 'T', psid: '555', name: 'Bat', owner_app_id: '42' }]);
});
