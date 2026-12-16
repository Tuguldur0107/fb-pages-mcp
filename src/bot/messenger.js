// Messenger Send API. Page tokens come from getPageToken(); they are never logged.
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

export function splitText(text, limit = 2000) {
  const parts = [];
  let rest = String(text || '').trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function createMessenger({ graphVersion, getPageToken, store, fetchImpl = fetch }) {
  const base = () => `https://graph.facebook.com/${graphVersion}`;

  async function call(pageId, pathPart, body, isForm = false) {
    const token = await getPageToken(pageId);
    const init = isForm
      ? { method: 'POST', body }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetchImpl(`${base()}/${pathPart}?access_token=${encodeURIComponent(token)}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const e = data.error || {};
      throw new Error(`Graph ${pathPart} failed (HTTP ${res.status}, code ${e.code ?? '?'}): ${e.message || 'unknown error'}`);
    }
    return data;
  }

  return {
    async typing(pageId, psid) {
      await call(pageId, `${pageId}/messages`, { recipient: { id: psid }, sender_action: 'typing_on' }).catch(() => undefined);
    },
    async sendText(pageId, psid, text) {
      for (const part of splitText(text)) {
        await call(pageId, `${pageId}/messages`, { recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text: part } });
      }
    },
    /** Uploads a local image once per page (reusable attachment_id cached in bot_assets), then sends it. */
    async sendImageFile(pageId, psid, filePath) {
      const bytes = await readFile(filePath);
      const key = `${pageId}:${path.basename(filePath)}:${crypto.createHash('sha1').update(bytes).digest('hex')}`;
      let att = await store.assetGet(key);
      if (!att) {
        const form = new FormData();
        form.append('message', JSON.stringify({ attachment: { type: 'image', payload: { is_reusable: true } } }));
        const type = filePath.endsWith('.png') ? 'image/png' : 'image/jpeg';
        form.append('filedata', new Blob([bytes], { type }), path.basename(filePath));
        const data = await call(pageId, `${pageId}/message_attachments`, form, true);
        att = String(data.attachment_id);
        await store.assetSet(key, att);
      }
      await call(pageId, `${pageId}/messages`, {
        recipient: { id: psid }, messaging_type: 'RESPONSE',
        message: { attachment: { type: 'image', payload: { attachment_id: att } } },
      });
    },
    async subscribePage(pageId) {
      return call(pageId, `${pageId}/subscribed_apps`, { subscribed_fields: 'messages,messaging_postbacks,message_echoes' });
    },
  };
}
