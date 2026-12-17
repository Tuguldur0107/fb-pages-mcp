// Processes one queued Messenger event (a bot_reply job payload).
import { costUsd } from './pricing.js';
import { defaultAutoReply, commentMatches, getIceAnswers } from './settings.js';
import { sendRefs, bizproPath } from './attachments.js';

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
  let sent;
  try {
    sent = await deps.messenger.privateReply(ev.page_id, ev.comment_id, cfg.commentText, cfg.commentButton);
  } catch (e) {
    console.error('[bot] private reply failed for comment', ev.comment_id, e.message);
    return { skipped: 'private reply failed', error: e.message };
  }
  const psid = sent?.recipient_id ? String(sent.recipient_id) : null;
  await store.saveCommentReply({ ...key, psid });
  if (psid) {
    const conv = await store.conversation(ev.page_id, psid, brand.key);
    await store.addMessage(conv.id, 'system', `[Пост/reel-д коммент бичсэн: ${String(ev.text || '').slice(0, 300)}]`);
    await store.addMessage(conv.id, 'assistant', cfg.commentText);
    await store.addMessage(conv.id, 'system', COMMENT_OFFER_MARKER);
  }
  return { privateReply: true, psid };
}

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
  const autoOffer = !!(cfg.firstMessage && brand.priceOffer && offerRefs.length && firstContact
    && !(await store.hasMessageSince(conv.id, 'system', PRICE_OFFER_MARKER, weekAgo)));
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

  const history = toHistory(await store.recentMessages(conv.id, deps.historyTurns));
  let system = deps.systemPromptFor(brand.key);
  if (autoOffer) system += `\n\nЭнэ бол харилцагчийн анхны мессеж. Таны хариултын дараа үнийн саналын ${offerRefs.length} хавсралт (зураг, файл) автоматаар илгээгдэнэ: хариултдаа үүнийг нэг өгүүлбэрээр дурд, send_price_offer дуудах шаардлагагүй.`;
  const out = await deps.llm.respond({ system, brand, history });

  const names = new Set(out.actions.map((a) => a.name));
  let text = out.text;
  if (!text && names.has('handoff_to_human')) text = HANDOFF_TEXT;
  if (text) {
    await deps.messenger.sendText(ev.page_id, ev.psid, text);
    await store.addMessage(conv.id, 'assistant', text, { model: out.model, inputTokens: out.usage?.input, outputTokens: out.usage?.output });
  }

  const result = { replied: !!text, actions: [...names] };
  const who = `${brand.name} · PSID ${ev.psid}`;

  for (const a of out.actions.filter((x) => x.name === 'save_lead')) {
    const l = a.input || {};
    await store.saveLead({ pageId: ev.page_id, psid: ev.psid, brand: brand.key, name: l.name, phone: l.phone, company: l.company, need: l.need });
    await notify.send(`🧲 Шинэ лид (${who})\nНэр: ${l.name || '-'}\nУтас: ${l.phone || '-'}\nБайгууллага: ${l.company || '-'}\nХэрэгцээ: ${l.need || '-'}\nСүүлийн мессеж: ${ev.text}`);
  }

  if ((autoOffer || names.has('send_price_offer')) && brand.priceOffer) {
    if (!(await store.hasMessageSince(conv.id, 'system', PRICE_OFFER_MARKER, weekAgo))) {
      result.imagesSent = await sendOffer(deps, ev, conv, autoOffer ? offerRefs : cfg.attachments, who);
    }
  }

  for (const a of out.actions.filter((x) => x.name === 'note_unknown_question')) {
    await store.addEvent(conv.id, 'unknown', { question: a.input?.question || ev.text, detail: a.input?.missing || null });
  }

  const handoff = out.actions.find((x) => x.name === 'handoff_to_human');
  if (handoff) {
    await store.addEvent(conv.id, 'handoff', { question: ev.text, detail: handoff.input?.reason || null });
    await store.setStatus(conv.id, 'human', pauseUntil);
    await notify.send(`🙋 Хүн хэрэгтэй (${who})\nШалтгаан: ${handoff.input?.reason || '-'}\nХэрэглэгч: ${ev.text}\nPage Inbox-оос хариулна уу. Бот энэ ярианд ${deps.pauseHours} цаг дуугүй.`);
  }
  return result;
}
