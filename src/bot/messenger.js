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

  async function req(pageId, method, pathPart, { query = {}, body } = {}) {
    const token = await getPageToken(pageId);
    const qs = new URLSearchParams({ ...query, access_token: token });
    const init = { method };
    if (body) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(body); }
    const res = await fetchImpl(`${base()}/${pathPart}?${qs}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const e = data.error || {};
      throw new Error(`Graph ${method} ${pathPart} failed (HTTP ${res.status}, code ${e.code ?? '?'}): ${e.message || 'unknown error'}`);
    }
    return data;
  }

  return {
    /** Apps subscribed to the Page's webhooks, and the Page's Messenger profile (ice breakers, greeting, get started). */
    async diagnose(pageId) {
      const out = {};
      try {
        const apps = await req(pageId, 'GET', `${pageId}/subscribed_apps`);
        out.subscribed_apps = (apps.data || []).map((a) => ({ id: a.id, name: a.name, fields: a.subscribed_fields }));
      } catch (e) { out.subscribed_apps_error = e.message; }
      try {
        const prof = await req(pageId, 'GET', 'me/messenger_profile', { query: { fields: 'ice_breakers,greeting,get_started,persistent_menu' } });
        out.messenger_profile = prof.data?.[0] || {};
      } catch (e) { out.messenger_profile_error = e.message; }
      return out;
    },
    /**
     * Latest Messenger threads of the Page and which app controls each one (conversation routing).
     * A thread controlled by another app never reaches this app's webhook.
     */
    /** Newest comments (and replies) on the Page's latest posts and reels, flattened. */
    async recentComments(pageId, { posts = 10, perPost = 25 } = {}) {
      const data = await req(pageId, 'GET', `${pageId}/posts`, { query: {
        limit: String(posts),
        fields: `id,comments.order(reverse_chronological).limit(${perPost}){id,message,created_time,from{id},parent{id}}`,
      } });
      const out = [];
      for (const post of data.data || []) {
        for (const c of post.comments?.data || []) {
          out.push({ comment_id: String(c.id), post_id: String(post.id), parent_id: c.parent?.id ? String(c.parent.id) : null,
            from_id: c.from?.id ? String(c.from.id) : null, text: String(c.message || '').trim(), created_time: c.created_time });
        }
      }
      return out;
    },
    async recentThreads(pageId, limit = 3) {
      const conv = await req(pageId, 'GET', `${pageId}/conversations`, {
        query: { platform: 'messenger', fields: 'participants,updated_time', limit: String(limit) },
      });
      const out = [];
      for (const c of conv.data || []) {
        const user = (c.participants?.data || []).find((p) => String(p.id) !== String(pageId)) || {};
        const t = { updated_time: c.updated_time, psid: user.id, name: user.name };
        if (user.id) {
          try {
            const o = await req(pageId, 'GET', 'me/thread_owner', { query: { recipient: String(user.id) } });
            t.owner_app_id = String(o.data?.[0]?.thread_owner?.app_id ?? '');
          } catch (e) { t.owner_error = e.message; }
        }
        out.push(t);
      }
      return out;
    },
    /** Make this app the controller of one thread (needs the app to be allowed to take control in conversation routing). */
    async takeThreadControl(pageId, psid) {
      return req(pageId, 'POST', 'me/take_thread_control', { body: { recipient: { id: String(psid) }, metadata: 'pages-mcp bot' } });
    },
    /** Replace the Page's ice breakers (conversation starters). Empty list removes them. */
    async setIceBreakers(pageId, questions) {
      if (!questions.length) return req(pageId, 'DELETE', 'me/messenger_profile', { body: { fields: ['ice_breakers'] } });
      return req(pageId, 'POST', 'me/messenger_profile', {
        body: { ice_breakers: [{ locale: 'default', call_to_actions: questions.map((q, i) => ({ question: q, payload: `ICE_${i + 1}` })) }] },
      });
    },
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
      const mime = filePath.endsWith('.png') ? 'image/png' : 'image/jpeg';
      return this.sendBytes(pageId, psid, { name: path.basename(filePath), mime, kind: 'image', data: bytes });
    },
    /** Sends an image or a file (PDF) from memory; uploaded once per page and content. */
    async sendBytes(pageId, psid, { name, mime, kind, data }) {
      const bytes = Buffer.from(data);
      const type = kind === 'image' ? 'image' : 'file';
      const key = `${pageId}:${name}:${crypto.createHash('sha1').update(bytes).digest('hex')}`;
      let att = await store.assetGet(key);
      if (!att) {
        const form = new FormData();
        form.append('message', JSON.stringify({ attachment: { type, payload: { is_reusable: true } } }));
        form.append('filedata', new Blob([bytes], { type: mime }), name);
        const res = await call(pageId, `${pageId}/message_attachments`, form, true);
        att = String(res.attachment_id);
        await store.assetSet(key, att);
      }
      await call(pageId, `${pageId}/messages`, {
        recipient: { id: psid }, messaging_type: 'RESPONSE',
        message: { attachment: { type, payload: { attachment_id: att } } },
      });
    },
    /**
     * One private Messenger reply to a comment on a Page post or reel (allowed once per comment, within 7 days).
     * A quick-reply button lets the person answer, which opens the normal 24-hour messaging window.
     * Returns { recipient_id (the person's PSID), message_id }.
     */
    async privateReply(pageId, commentId, text, button) {
      const message = { text: String(text).slice(0, 2000) };
      if (button) message.quick_replies = [{ content_type: 'text', title: String(button).slice(0, 20), payload: 'PRICE_OFFER' }];
      try {
        return await call(pageId, `${pageId}/messages`, { recipient: { comment_id: String(commentId) }, message });
      } catch (e) {
        if (!button) throw e;
        return call(pageId, `${pageId}/messages`, { recipient: { comment_id: String(commentId) }, message: { text: message.text } });
      }
    },
    /** feed: also receive comments on posts and reels (needs the "feed" field in the app's Page webhook). */
    async subscribePage(pageId, { feed = false } = {}) {
      return call(pageId, `${pageId}/subscribed_apps`, { subscribed_fields: `messages,messaging_postbacks,message_echoes${feed ? ',feed' : ''}` });
    },
  };
}
