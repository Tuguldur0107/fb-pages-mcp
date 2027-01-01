// Processes one queued Messenger event (a bot_reply job payload).
import { costUsd } from './pricing.js';
import { defaultAutoReply, commentMatches, getIceAnswers } from './settings.js';
import { sendRefs, bizproPath } from './attachments.js';
import { impliedTopics, pickTopics, topicPath, topicMarker } from './topics.js';

export const PRICE_OFFER_MARKER = '[Үнийн саналын 11 зураг илгээсэн]';
export const COMMENT_OFFER_MARKER = '[Коммент: үнийн санал санал болгосон]';
export const HANDOFF_TEXT = 'Таны асуултыг манай менежерт дамжууллаа. Менежер удахгүй холбогдоно.';
const HOUR = 3600_000;

// Start of the current day in the given offset (minutes east of UTC), as a UTC Date.
export function startOfDay(now, tzOffsetMinutes = 480) {
  const local = new Date(now.getTime() + tzOffsetMinutes * 60_000);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - tzOffsetMinutes * 60_000);
}

export async function costSince(store, since) {
  return (await store.usageByModel(since)).reduce((sum, u) => sum + (costUsd(u.model, u.input_tokens, u.output_tokens) || 0), 0);
}

export function priceOfferFiles(assetsDir, which = null) {
  const nums = Array.isArray(which) ? which : Array.from({ length: 11 }, (_, i) => i + 1);
  return nums.map((n) => bizproPath(assetsDir, n));
}

// Sends attachment refs (built-in images and uploaded files) and marks the chat so the automatic set is not repeated.
async function sendOffer(deps, ev, conv, refs, who) {
  let sent = 0;
  try {
    sent = await sendRefs({ refs, store: deps.store, messenger: deps.messenger, assetsDir: deps.assetsDir, pageId: ev.page_id, psid: ev.psid });
  } catch (e) {
    console.error('[bot] attachments failed', e.message);
    await deps.notify.send(`⚠️ Хавсралт илгээж чадсангүй (${who}): ${e.message}`);
  }
  if (sent) await deps.store.addMessage(conv.id, 'system', PRICE_OFFER_MARKER);
  return sent;
}

// Sends single images by topic. The marker lists only what went out, so the model's history stays true.
async function sendTopics(deps, ev, conv, topics, who) {
  const sent = [];
  try {
    for (const key of topics) {
      await deps.messenger.sendImageFile(ev.page_id, ev.psid, topicPath(deps.assetsDir, key));
      sent.push(key);
    }
  } catch (e) {
    console.error('[bot] topic images failed', e.message);
    await deps.notify.send(`⚠️ Зураг илгээж чадсангүй (${who}): ${e.message}`);
  }
  if (sent.length) await deps.store.addMessage(conv.id, 'system', topicMarker(sent));
  return sent;
}

// The model sees our system records in its history and may copy one; customers must never get it.
const RECORD = /\[(?:Зураг илгээсэн|Үнийн саналын \d+ зураг илгээсэн|Ажилтанд мэдэгдсэн|Коммент)[^\]]*\]/gu;
export const stripRecords = (text) => String(text || '').replace(RECORD, '').replace(/\n{3,}/g, '\n\n').trim();

const digits = (v) => String(v || '').replace(/\D/g, '').slice(-8);
// Same contact: the new call brings no phone number that differs from the open lead's.
const sameContact = (open, l) => !digits(l.phone) || !digits(open.phone) || digits(l.phone) === digits(open.phone);
const joinNeed = (a, b) => (!b || (a || '').includes(b) ? a : a ? `${a}; ${b}` : b)?.slice(-500) ?? null;

async function autoReplySettings(deps) {
  if (deps.settings) return deps.settings.autoReply();
  return { ...defaultAutoReply({}), firstMessage: !!deps.autoPriceOffer };
}

/**
 * A new comment on a Page post or reel: one private Messenger reply with a button.
 * When the person answers, handleEvent sends the price images (see COMMENT_OFFER_MARKER).
 */
export async function handleComment(ev, deps) {
  const { store } = deps;
  const brand = deps.brandForPage(ev.page_id);
  if (!brand) return { skipped: 'unknown page' };
  if (!brand.priceOffer) return { skipped: 'brand has no price offer' };
  const cfg = await autoReplySettings(deps);
  if (!cfg.comments) return { skipped: 'comment replies off' };
  if (!commentMatches(ev.text, cfg.keywords)) return { skipped: 'no keyword' };
  const key = { commentId: ev.comment_id, pageId: ev.page_id, postId: ev.post_id, fromId: ev.from_id };
  // One private reply per person in frequencyDays, across all posts and reels.
  const since = new Date(Date.now() - cfg.frequencyDays * 24 * 3600_000);
  if (await store.commentReplied({ ...key, since })) return { skipped: 'already replied' };
  // Thanks and good wishes get a polite word without the offer. Kept under its own person key, so a later
  // question from the same person still gets the normal reply.
  const courtesy = isCourtesy(ev.text);
  if (courtesy) {
    key.fromId = `courtesy:${ev.from_id}`;
    if (await store.commentReplied({ ...key, since })) return { skipped: 'already thanked' };
  }
  const replyText = courtesy ? COURTESY_COMMENT_TEXT : cfg.commentText;
  let sent;
  try {
    sent = await deps.messenger.privateReply(ev.page_id, ev.comment_id, replyText, courtesy ? null : cfg.commentButton);
  } catch (e) {
    console.error('[bot] private reply failed for comment', ev.comment_id, e.message);
    return { skipped: 'private reply failed', error: e.message };
  }
  const psid = sent?.recipient_id ? String(sent.recipient_id) : null;
  await store.saveCommentReply({ ...key, psid });
  if (psid) {
    const conv = await store.conversation(ev.page_id, psid, brand.key);
    await store.addMessage(conv.id, 'system', `[Пост/reel-д коммент бичсэн: ${String(ev.text || '').slice(0, 300)}]`);
    await store.addMessage(conv.id, 'assistant', replyText);
    if (!courtesy) await store.addMessage(conv.id, 'system', COMMENT_OFFER_MARKER);
  }
  return courtesy ? { privateReply: true, courtesy, psid } : { privateReply: true, psid };
}

// A bare greeting carries no request, so it never creates or changes a lead.
const GREETING = /^((сайн|sain)(\s*(байна|бна|baina|bna))?(\s*(уу|юу|uu|yy))?|(байна|бна)\s*уу|sn\s*bn(\s*uu)?|hi|hello|hey|(өглөө|өдр|орой|үд)[\p{L}]*\s*мэнд|мэнд)(\s+(та|та бүхэн|chipmo|чипмо|entry))?[\s!.?,🙂👋]*$/iu;
export const isGreeting = (text) => GREETING.test(String(text || '').trim());

// Thanks or good wishes and nothing else: answered politely, never with the price offer.
const COURTESY = /(баярла(лаа|аа|ж байна)|баяр\s*хүрг|гялайлаа|таларха[жнлх]|мэнд\s*(хүрг|дэвшүүл)|амжилт|ерөө[еёжн]?|өргөжин|тэлэг|сайн\s*сайхн?[аы]?н?|bayarla(laa|a)|bayar\s*hurg|amjilt|\bthank(s| you)?\b|congrat|happy new year|good luck)/iu;
// Any sign of a question, an interest or a yes keeps the message on the normal path.
const INTEREST = /[?]|\d{6,}|(?<!\p{L})(үнэ(?!хээр|нч|лэ)|une(?!h)|хэд|хямдрал|санал|захиал|ав(ъя|ья|я|маар|ах|на)(?!\p{L})|худалда[жнв]|демо|багц|шошго|төхөөрөмж|программ|уншигч|принтер|утас|дугаар|хаяг|холбо|мэдээлэл|танилцуулга|сонирх|явуул|илгээ|өгөөч|хэрэгтэй|ямар|яаж|хаана|хэзээ|хэн|яагаад|юу|уу|үү|вэ|бэ|тийм|тэгье|болно|асуу|гомдол|demo|price|how|what|rfid)/iu;
export function isCourtesy(text) {
  const t = String(text || '').trim();
  return t.length > 0 && t.length <= 300 && COURTESY.test(t) && !INTEREST.test(t);
}
export const COURTESY_COMMENT_TEXT = 'Баярлалаа! Танд ч бас сайн сайхан бүхнийг хүсэн ерөөе.';

// The menu's "Үнийн санал" and the button under our comment reply ask for the images outright.
const OFFER_REQUEST = /^үнийн санал(\s+(авах|авъя|авя|өгөөч|явуулаач))?[\s!.?]*$/iu;
export const isOfferRequest = (text) => OFFER_REQUEST.test(String(text || '').trim());

// "Менежер удахгүй холбогдоно", "ажилтан танд хэлэх болно". Sentences that first ask for a phone number
// ("утсаа үлдээвэл менежер холбогдоно") are an offer, not a promise.
export function promisesStaff(text) {
  return String(text || '').split(/[.!?\n]+/).some((s) => /(менежер|ажилтан)/iu.test(s)
    && /(холбогдоно|холбогдох болно|холбогдож|хэлнэ|хэлэх болно|хариулна|хариулах болно|илгээнэ|илгээх болно)/iu.test(s)
    && !/(үлдээ|(?<!\p{L})бол(?!\p{L})|(?<!(?<!\p{L})эс)вэл|вал|вол|вөл)/iu.test(s));
}
export const STAFF_ALERT_MARKER = '[Ажилтанд мэдэгдсэн]';

// Turns stored rows into model history; staff replies are shown to the model as assistant turns.
export function toHistory(rows) {
  return rows
    .filter((r) => ['user', 'assistant', 'staff', 'system'].includes(r.role))
    .map((r) => ({ role: r.role === 'user' ? 'user' : 'assistant', text: r.role === 'staff' ? `[Ажилтан] ${r.text}` : r.text }));
}

/**
 * deps: { store, llm, messenger, notify, brandForPage, systemPromptFor, appId, assetsDir,
 *         pauseHours, maxUserMsgsPerDay, maxAiCallsPerDay, historyTurns, now }
 */
export async function handleEvent(ev, deps) {
  const { store, notify } = deps;
  const now = deps.now ? deps.now() : new Date();
  if (ev.type === 'comment') return handleComment(ev, deps);
  const brand = deps.brandForPage(ev.page_id);
  if (!brand) return { skipped: 'unknown page' };
  const conv = await store.conversation(ev.page_id, ev.psid, brand.key);
  const pauseUntil = new Date(now.getTime() + deps.pauseHours * HOUR);

  if (ev.type === 'echo') {
    // Our own app's sends echo back with our app_id: ignore. Anything else is a person replying from the Page.
    if (deps.appId && String(ev.app_id || '') === String(deps.appId)) return { skipped: 'own echo' };
    await store.addMessage(conv.id, 'staff', ev.text || '[ажилтан хариулсан]', { mid: ev.mid });
    await store.setStatus(conv.id, 'human', pauseUntil);
    return { paused: 'staff replied' };
  }

  const inserted = await store.addMessage(conv.id, 'user', ev.text, { mid: ev.mid });
  if (!inserted) return { skipped: 'duplicate' };

  if (conv.status === 'human') {
    if (conv.paused_until && new Date(conv.paused_until) > now) return { skipped: 'paused' };
    await store.setStatus(conv.id, 'bot', null);
  }
  const dayAgo = new Date(now.getTime() - 24 * HOUR);
  if ((await store.countUserMessagesSince(conv.id, dayAgo)) > deps.maxUserMsgsPerDay) return { skipped: 'user daily cap' };
  // Daily AI limits: past either one the bot stops calling the model, tells the customer a manager
  // will answer, and hands the chat to staff. Staff get one alert per day.
  const today = startOfDay(now, deps.tzOffsetMinutes ?? 480);
  let cap = null;
  if ((await store.countAiCallsSince(dayAgo)) >= deps.maxAiCallsPerDay) cap = `AI дуудлагын хязгаар (${deps.maxAiCallsPerDay}/өдөр)`;
  else if (deps.dailyCostUsd > 0) {
    const spent = await costSince(store, today);
    if (spent >= deps.dailyCostUsd) cap = `AI зардлын хязгаар ($${deps.dailyCostUsd}/өдөр, өнөөдөр $${spent.toFixed(2)})`;
  }
  if (cap) {
    if (!(await store.hasEventSince('cap', today))) {
      await notify.send(`⚠️ Messenger бот: ${cap} хүрлээ. Бот маргааш хүртэл шинэ чатуудыг ажилтанд шилжүүлнэ.`);
    }
    await store.addEvent(conv.id, 'cap', { question: ev.text, detail: cap });
    await deps.messenger.sendText(ev.page_id, ev.psid, HANDOFF_TEXT);
    await store.addMessage(conv.id, 'assistant', HANDOFF_TEXT);
    await store.setStatus(conv.id, 'human', pauseUntil);
    await notify.send(`🙋 Хүн хэрэгтэй (${brand.name} · PSID ${ev.psid})\nШалтгаан: ${cap}\nХэрэглэгч: ${ev.text}`);
    return { skipped: 'ai daily cap', handedOff: true };
  }

  await deps.messenger.typing(ev.page_id, ev.psid);
  const cfg = await autoReplySettings(deps);
  const weekAgo = new Date(now.getTime() - cfg.frequencyDays * 24 * HOUR);
  // A new chat's first message, or an answer to our private reply to a comment: the chosen attachments go out
  // automatically after the reply, at most once per person in frequencyDays.
  const viaComment = await store.hasMessageSince(conv.id, 'system', COMMENT_OFFER_MARKER, weekAgo);
  const offerRefs = viaComment ? cfg.commentAttachments : cfg.attachments;
  const firstContact = viaComment || (await store.countUserMessagesSince(conv.id, new Date(0))) === 1;
  const offerDue = !!(brand.priceOffer && offerRefs.length
    && !(await store.hasMessageSince(conv.id, 'system', PRICE_OFFER_MARKER, weekAgo)));
  // Only while the offer could still go out by itself; later thank-yous in a chat need no special care.
  const courtesy = offerDue && isCourtesy(ev.text);
  const autoOffer = offerDue && !courtesy && ((cfg.firstMessage && firstContact) || isOfferRequest(ev.text));
  // A tap on a suggested question with a saved fixed answer: send it as written, no AI call.
  const ice = /^ICE_([1-4])$/.exec(ev.payload || '');
  const fixed = ice && store.getSetting ? (await getIceAnswers(store, ev.page_id))[Number(ice[1]) - 1] : null;
  if (fixed?.text) {
    await deps.messenger.sendText(ev.page_id, ev.psid, fixed.text);
    await store.addMessage(conv.id, 'assistant', fixed.text);
    const result = { replied: true, fixedAnswer: Number(ice[1]) };
    // The answer's own attachments always go with it; otherwise the automatic first-contact set, if due.
    const refs = fixed.attachments.length ? fixed.attachments : autoOffer ? offerRefs : [];
    if (refs.length) result.imagesSent = await sendOffer(deps, ev, conv, refs, `${brand.name} · PSID ${ev.psid}`);
    return result;
  }

  const rows = await store.recentMessages(conv.id, deps.historyTurns);
  const history = toHistory(rows);
  let system = deps.systemPromptFor(brand.key);
  if (autoOffer) system += `\n\n${firstContact ? 'Энэ бол харилцагчийн анхны мессеж. ' : ''}Таны хариултын дараа үнийн саналын ${offerRefs.length} хавсралт (зураг, файл) автоматаар илгээгдэнэ: хариултдаа үүнийг нэг өгүүлбэрээр дурд, send_price_offer дуудах шаардлагагүй.`;
  // The history may say the images were sent long ago; the model cannot see dates, so tell it they may go again.
  else if (offerDue && await store.hasMessageSince(conv.id, 'system', PRICE_OFFER_MARKER, new Date(0))) {
    system += `\n\nҮнийн саналын зургийг ${cfg.frequencyDays} хоногоос өмнө илгээсэн тул дахин илгээж болно: харилцагч үнэ, багц, үнийн санал сонирхвол send_price_offer дууд. "Өмнө нь илгээсэн, дахин илгээхгүй" гэж бүү хэл.`;
  }
  if (courtesy) system += '\n\nХарилцагч зөвхөн талархал эсвэл ерөөл бичсэн байна: нэг богино өгүүлбэрээр дулаан хариул. Үнэ, багц бүү дурд, юу сонирхож байгааг бүү асуу, send_price_offer, send_images, save_lead бүү дууд.';
  const before = rows.filter((r) => r.role === 'user').at(-2)?.created_at;
  const idleDays = before ? Math.floor((now - new Date(before)) / (24 * HOUR)) : 0;
  if (idleDays >= 1) {
    system += `\n\nХарилцагч ${idleDays} хоногийн дараа дахин бичиж байна. Өмнө үлдээсэн утас, хүсэлт байвал аль хэдийн бүртгэгдсэн. Зөвхөн сүүлийн мессежид нь хариул. Зүгээр мэндэлсэн бол мэндлээд юугаар туслахыг асуу, save_lead бүү дууд.`;
  }
  const out = await deps.llm.respond({ system, brand, history });
  if (courtesy) out.actions = out.actions.filter((x) => !['send_price_offer', 'send_images', 'save_lead'].includes(x.name));

  const names = new Set(out.actions.map((a) => a.name));
  let text = stripRecords(out.text);
  if (!text && names.has('handoff_to_human')) text = HANDOFF_TEXT;
  if (text) {
    await deps.messenger.sendText(ev.page_id, ev.psid, text);
    await store.addMessage(conv.id, 'assistant', text, { model: out.model, inputTokens: out.usage?.input, outputTokens: out.usage?.output });
  }

  const result = { replied: !!text, actions: [...names] };
  const who = `${brand.name} · PSID ${ev.psid}`;
  // Staff alerts link to the chat itself, so the person who sees one can answer straight away.
  const answerAt = deps.adminUrl ? `Хариулах: ${deps.adminUrl}/admin/c/${conv.id}\n` : 'Page Inbox-оос хариулна уу. ';

  for (const a of out.actions.filter((x) => x.name === 'save_lead')) {
    if (isGreeting(ev.text)) continue;
    const l = a.input || {};
    // The same person asking again adds to their open lead instead of making a second one.
    const open = await store.openLead(ev.page_id, ev.psid);
    if (open && sameContact(open, l)) {
      await store.extendLead(open.id, { name: l.name, phone: l.phone, company: l.company, need: joinNeed(open.need, l.need) });
      await notify.send(`🔁 Өмнөх лид дахин бичлээ (${who})\nУтас: ${l.phone || open.phone || '-'}\nБайгууллага: ${l.company || open.company || '-'}\nХэрэгцээ: ${l.need || '-'}\nСүүлийн мессеж: ${ev.text}`);
      continue;
    }
    await store.saveLead({ pageId: ev.page_id, psid: ev.psid, brand: brand.key, name: l.name, phone: l.phone, company: l.company, need: l.need });
    await notify.send(`🧲 Шинэ лид (${who})\nНэр: ${l.name || '-'}\nУтас: ${l.phone || '-'}\nБайгууллага: ${l.company || '-'}\nХэрэгцээ: ${l.need || '-'}\nСүүлийн мессеж: ${ev.text}`);
  }

  let offerSent = [];
  if ((autoOffer || names.has('send_price_offer')) && brand.priceOffer) {
    if (!(await store.hasMessageSince(conv.id, 'system', PRICE_OFFER_MARKER, weekAgo))) {
      offerSent = autoOffer ? offerRefs : cfg.attachments;
      result.imagesSent = await sendOffer(deps, ev, conv, offerSent, who);
    }
  }
  if (brand.priceOffer) {
    let topics = pickTopics(out.actions, offerSent);
    // The full offer went out a few days ago and is not repeated: send the package comparison, so the reply is not an empty promise.
    if (names.has('send_price_offer') && !offerSent.length && !topics.length && cfg.attachments.length) topics = ['package_compare'];
    // The model answered but sent no image: add the plainly matching one, at most once a day per chat.
    if (!topics.length && !offerSent.length && text && !names.has('handoff_to_human')) {
      for (const k of impliedTopics(ev.text, text)) {
        if (!(await store.hasMessageSince(conv.id, 'system', topicMarker([k]), dayAgo))) topics.push(k);
      }
    }
    if (topics.length) result.topicsSent = await sendTopics(deps, ev, conv, topics, who);
  }

  for (const a of out.actions.filter((x) => x.name === 'note_unknown_question')) {
    await store.addEvent(conv.id, 'unknown', { question: a.input?.question || ev.text, detail: a.input?.missing || null });
  }

  const handoff = out.actions.find((x) => x.name === 'handoff_to_human');
  if (handoff) {
    await store.addEvent(conv.id, 'handoff', { question: ev.text, detail: handoff.input?.reason || null });
    await store.setStatus(conv.id, 'human', pauseUntil);
    await notify.send(`🙋 Хүн хэрэгтэй (${who})\nШалтгаан: ${handoff.input?.reason || '-'}\nХэрэглэгч: ${ev.text}\n${answerAt}Бот энэ ярианд ${deps.pauseHours} цаг дуугүй.`);
  } else if (promisesStaff(text) && !names.has('save_lead') && !(await store.hasMessageSince(conv.id, 'system', STAFF_ALERT_MARKER, dayAgo))) {
    // The bot told the customer a person will answer but handed nothing over: tell staff, at most once a day per chat.
    // The bot keeps answering.
    await store.addMessage(conv.id, 'system', STAFF_ALERT_MARKER);
    await notify.send(`🙋 Ажилтны хариу хүлээж байна (${who})\nХэрэглэгч: ${ev.text}\nБот: ${text}\n${answerAt}Бот энэ ярианд хариулсаар байна.`);
    result.staffAlerted = true;
  }
  return result;
}
