// "Автомат хариулт" settings, kept in bot_settings and edited in /admin.
// Defaults come from the environment so a fresh install behaves like before.

export const PRICE_IMAGE_COUNT = 11;

export function defaultAutoReply(env = process.env) {
  return {
    firstMessage: env.BOT_AUTO_PRICE_OFFER !== '0', // send the images on a new chat's first message
    images: Array.from({ length: PRICE_IMAGE_COUNT }, (_, i) => i + 1), // which of the 11 images
    frequencyDays: 7, // at most once per person in this many days
    comments: false, // private Messenger reply to comments on posts and reels
    keywords: [], // empty = every comment
    commentText: 'Сайн байна уу! Сэтгэгдэл үлдээсэнд баярлалаа. Манай үнийн саналыг Messenger-ээр илгээе, доорх товчийг дарна уу.',
    commentButton: 'Үнийн санал авах',
  };
}

const clampInt = (v, lo, hi, d) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** Cleans a settings object from the form or the database; unknown keys are dropped. */
export function normalizeAutoReply(input = {}, base = defaultAutoReply()) {
  const v = { ...base, ...input };
  const images = [...new Set((Array.isArray(v.images) ? v.images : [v.images]).map((x) => Number.parseInt(x, 10)))]
    .filter((n) => n >= 1 && n <= PRICE_IMAGE_COUNT).sort((a, b) => a - b);
  const keywords = (Array.isArray(v.keywords) ? v.keywords : String(v.keywords || '').split(/[,\n]/))
    .map((k) => String(k).trim()).filter(Boolean).slice(0, 30).map((k) => k.slice(0, 40));
  return {
    firstMessage: v.firstMessage === true || v.firstMessage === 'on' || v.firstMessage === 'true',
    images,
    frequencyDays: clampInt(v.frequencyDays, 1, 90, 7),
    comments: v.comments === true || v.comments === 'on' || v.comments === 'true',
    keywords,
    commentText: String(v.commentText || base.commentText).trim().slice(0, 600) || base.commentText,
    commentButton: String(v.commentButton || base.commentButton).trim().slice(0, 20) || base.commentButton,
  };
}

/** True when the comment should get a reply under these settings. */
export function commentMatches(text, keywords) {
  if (!keywords.length) return true;
  const t = String(text || '').toLowerCase();
  return keywords.some((k) => t.includes(k.toLowerCase()));
}

/** Reads settings with a short cache so every webhook event does not hit the database. */
export function createSettings({ store, ttlMs = 15_000, env = process.env }) {
  let cached = null; let at = 0;
  return {
    async autoReply() {
      if (cached && Date.now() - at < ttlMs) return cached;
      const saved = await store.getSetting('auto_reply').catch(() => null);
      cached = normalizeAutoReply(saved || {}, defaultAutoReply(env));
      if (!saved) cached.firstMessage = defaultAutoReply(env).firstMessage;
      at = Date.now();
      return cached;
    },
    async saveAutoReply(input) {
      const v = normalizeAutoReply(input, defaultAutoReply(env));
      await store.setSetting('auto_reply', v);
      cached = v; at = Date.now();
      return v;
    },
  };
}
