// Telegram alerts for leads and hand-offs. Skipped (logged only) when TELEGRAM_* is not set.
// The bot token is never logged; error texts come from Telegram's own "description".
export function createNotifier({ token, chatId, fetchImpl = fetch }) {
  let chat = chatId ? String(chatId).trim() : '';
  let last = null; // { ok, at, error }

  async function api(method, body) {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.ok !== false, status: res.status, data };
  }

  async function sendTo(id, text) {
    const r = await api('sendMessage', { chat_id: id, text: text.slice(0, 4000), disable_web_page_preview: true });
    // A group that became a supergroup gets a new id; Telegram says which.
    const moved = r.data?.parameters?.migrate_to_chat_id;
    if (!r.ok && moved) {
      console.error(`[bot/notify] Telegram group moved to ${moved}; using it. Set TELEGRAM_CHAT_ID=${moved}.`);
      chat = String(moved);
      return api('sendMessage', { chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: true });
    }
    return r;
  }

  return {
    configured: () => !!(token && chat),
    chatId: () => chat,
    lastResult: () => last,
    async send(text) {
      if (!token || !chat) {
        console.log('[bot/notify]', text.split('\n')[0]);
        return false;
      }
      try {
        const r = await sendTo(chat, text);
        last = { ok: r.ok, at: new Date(), error: r.ok ? null : (r.data?.description || `HTTP ${r.status}`) };
        if (!r.ok) console.error('[bot/notify] Telegram failed', r.status, String(last.error).slice(0, 200));
        return r.ok;
      } catch (e) {
        last = { ok: false, at: new Date(), error: e.message };
        console.error('[bot/notify] Telegram error', e.message);
        return false;
      }
    },
    /** Which bot the token belongs to and whether it can see the chat, with a plain hint when it cannot. */
    async diagnose() {
      if (!token) return { configured: false, hint: 'TELEGRAM_BOT_TOKEN тохируулаагүй байна.' };
      const out = { configured: !!chat, chatId: chat };
      try {
        const me = await api('getMe');
        if (!me.ok) return { ...out, error: me.data?.description || `HTTP ${me.status}`, hint: 'Токен буруу эсвэл хүчингүй болсон байна. BotFather-аас токеноо шалгана уу.' };
        out.bot = me.data.result?.username ? `@${me.data.result.username}` : '';
        if (!chat) return { ...out, hint: 'TELEGRAM_CHAT_ID тохируулаагүй байна.' };
        const c = await api('getChat', { chat_id: chat });
        if (c.ok) {
          out.chat = { title: c.data.result?.title || c.data.result?.username || '', type: c.data.result?.type };
          return out;
        }
        out.error = c.data?.description || `HTTP ${c.status}`;
        const moved = c.data?.parameters?.migrate_to_chat_id;
        if (moved) out.hint = `Групп supergroup болж ID нь солигдсон: TELEGRAM_CHAT_ID-г ${moved} болгоно уу.`;
        else if (/not found/i.test(out.error)) out.hint = `${out.bot || 'Бот'} энэ группт нэмэгдээгүй, эсвэл группын ID буруу байна. Ботыг группт нэмээд, группын ID-г (ихэвчлэн -100-аар эхэлдэг) шалгана уу.`;
        else if (/kicked|forbidden/i.test(out.error)) out.hint = `${out.bot || 'Бот'}-ыг группээс хассан байна. Дахин нэмнэ үү.`;
        return out;
      } catch (e) {
        return { ...out, error: e.message };
      }
    },
  };
}
