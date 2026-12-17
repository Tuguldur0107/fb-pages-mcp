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

// ---------- Fixed answers to the Page's suggested questions (ice breakers) ----------
// Drafts shown in /admin for Chipmo's questions; they take effect only once someone saves them.
export const ICE_ANSWER_DRAFTS = {
  'RFID системийн үнэ хэд вэ?': {
    text: 'Манай RFID систем 3 багцтай (2,500 бараа, 1 салбараар тооцсон):\n• Эхлэл: 3,050,000₮ (эхний сарын программ багтсан)\n• Стандарт: 10,570,000₮ + программ 250,000₮/сар\n• Бүрэн: 23,100,000₮ + программ 250,000₮/сар\nДэлгэрэнгүй үнийн саналыг доор зургаар илгээлээ. Эцсийн үнийг танай барааны тоогоор гаргана, утасны дугаараа үлдээвэл менежер холбогдоно.',
    images: true,
  },
  'RFID тооллого ямар ашигтай вэ?': {
    text: 'RFID-ээр хэдэн зуун барааг нэг дор, хайрцгийг задлахгүй уншина. Гар тооллогын нарийвчлал ойролцоогоор 65-75% байдаг бол RFID-ээр 95%-иас дээш болж, 2 өдрийн тооллого 30 минут орчим болж богиносдог. Тооллогын үеэр дэлгүүрээ хаах шаардлагагүй, шилжүүлсэн бараа бүрэн ирсэн эсэхийг ч шууд шалгана. Танайх дэлгүүр, агуулах, эсвэл үндсэн хөрөнгийн бүртгэлд ашиглах уу?',
    images: false,
  },
  'Манай программтай холбогдох уу?': {
    text: 'Тийм. Chipmo-ийн RFID төхөөрөмжийг одоо ашиглаж буй системтэйгээ хамт ашиглаж болно. Түнш системүүд: SmartERP (Смарт Ложик), Odoo ERP (Asterisk Technologies), Cloud ERP (Artlab), SAP (Orchard). Систем байхгүй бол манай Bizpro программ (250,000₮/сар) бүх ажлыг нэг дор бүртгэнэ. Та ямар программ ашигладаг вэ?',
    images: false,
  },
  'Демо үзэж болох уу?': {
    text: 'Болно! Танай бараан дээр шошго, уншигч, программыг 30 минутад ажиллуулж үзүүлнэ. Нэр, утасны дугаар, байгууллагынхаа нэрийг үлдээгээрэй, менежер холбогдож цаг тохирно.',
    images: false,
  },
};

export const normalizeIceAnswers = (list) => (Array.isArray(list) ? list : []).slice(0, 4).map((a) => ({
  question: String(a?.question || '').trim().slice(0, 80),
  text: String(a?.text || '').trim().slice(0, 1000),
  images: a?.images === true || a?.images === 'on' || a?.images === 'true',
}));

/** Saved answers for a page, in ice-breaker order (payload ICE_1..ICE_4). */
export async function getIceAnswers(store, pageId) {
  return normalizeIceAnswers(await store.getSetting(`ice_answers:${pageId}`).catch(() => null));
}
export async function saveIceAnswers(store, pageId, list) {
  const v = normalizeIceAnswers(list);
  await store.setSetting(`ice_answers:${pageId}`, v);
  return v;
}
