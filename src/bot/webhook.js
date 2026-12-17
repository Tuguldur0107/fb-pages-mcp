// Messenger webhook: verify, check the signature on the raw body, queue events, answer 200 at once.
import crypto from 'node:crypto';
import express from 'express';

export function verifySignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !String(header).startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(String(header).slice(7), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Meta webhook body -> queue payloads. Delivery/read/reaction events are dropped.
export function extractEvents(body) {
  const out = [];
  if (body?.object !== 'page') return out;
  for (const entry of body.entry || []) {
    const pageId = String(entry.id);
    // Page feed: a new comment on a post or reel (boosted or not). The Page's own comments are skipped.
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (ch.field !== 'feed' || v.item !== 'comment' || v.verb !== 'add' || !v.comment_id) continue;
      if (String(v.from?.id || '') === pageId) continue;
      out.push({
        type: 'comment', page_id: pageId, mid: `comment:${v.comment_id}`, comment_id: String(v.comment_id),
        post_id: v.post_id ? String(v.post_id) : null, parent_id: v.parent_id ? String(v.parent_id) : null,
        from_id: v.from?.id ? String(v.from.id) : null, text: String(v.message || '').trim(), ts: v.created_time || null,
      });
    }
    for (const ev of entry.messaging || []) {
      const msg = ev.message;
      if (msg?.is_echo) {
        out.push({ type: 'echo', page_id: pageId, psid: String(ev.recipient?.id), mid: `echo:${msg.mid}`, app_id: msg.app_id ?? null, text: msg.text || '' });
        continue;
      }
      if (String(ev.sender?.id) === pageId) continue;
      let text = '';
      let mid = null;
      let payload = null;
      if (msg) {
        mid = msg.mid;
        text = (msg.text || '').trim();
        payload = msg.quick_reply?.payload || null;
        if (!text && msg.sticker_id) continue; // likes / stickers need no reply
        if (!text && msg.attachments?.length) text = `[Хэрэглэгч ${msg.attachments.map((a) => a.type).join(', ')} илгээсэн]`;
      } else if (ev.postback) {
        mid = ev.postback.mid || `pb:${ev.sender?.id}:${ev.timestamp}`;
        text = ev.postback.title || ev.postback.payload || '';
        payload = ev.postback.payload || null;
      }
      if (!mid || !text) continue;
      out.push({ type: 'message', page_id: pageId, psid: String(ev.sender.id), mid, text, ts: ev.timestamp || null, ...(payload ? { payload: String(payload) } : {}) });
    }
  }
  return out;
}

/** deps: { verifyToken, appSecret, enqueue(pageId, payload) -> Promise<boolean>, kick() } */
export function createWebhookRouter(deps) {
  const router = express.Router();
  router.get('/webhooks/messenger', (req, res) => {
    const ok = deps.verifyToken && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === deps.verifyToken;
    return ok ? res.type('text').send(String(req.query['hub.challenge'] ?? '')) : res.sendStatus(403);
  });
  router.post('/webhooks/messenger', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (!verifySignature(raw, req.get('x-hub-signature-256'), deps.appSecret)) return res.sendStatus(401);
    res.sendStatus(200);
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
    let queued = 0;
    for (const ev of extractEvents(body)) {
      try { if (await deps.enqueue(ev.page_id, ev)) queued++; }
      catch (e) {
        const hint = e.code === '23503' ? 'page is not connected (log in again via /auth/login)' : e.message;
        console.error('[bot/webhook] enqueue failed for page', ev.page_id, hint);
      }
    }
    if (queued) deps.kick();
  });
  return router;
}
