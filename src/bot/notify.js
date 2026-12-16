// Telegram alerts for leads and hand-offs. Skipped (logged only) when TELEGRAM_* is not set.
export function createNotifier({ token, chatId, fetchImpl = fetch }) {
  return {
    async send(text) {
      if (!token || !chatId) {
        console.log('[bot/notify]', text.split('\n')[0]);
        return false;
      }
      try {
        const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
        });
        if (!res.ok) console.error('[bot/notify] Telegram failed', res.status, (await res.text().catch(() => '')).slice(0, 200));
        return res.ok;
      } catch (e) {
        console.error('[bot/notify] Telegram error', e.message);
        return false;
      }
    },
  };
}
