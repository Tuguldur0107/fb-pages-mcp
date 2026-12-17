// Processes one queued Messenger event (a bot_reply job payload).
import path from 'node:path';
import { costUsd } from './pricing.js';

export const PRICE_OFFER_MARKER = '[Үнийн саналын 11 зураг илгээсэн]';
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

export function priceOfferFiles(assetsDir) {
  return Array.from({ length: 11 }, (_, i) => path.join(assetsDir, 'bizpro', `chipmo-une-sanal-${String(i + 1).padStart(2, '0')}.png`));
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
  const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR);
  // First message of a new chat on a price-offer brand: the 11 images go out automatically after the reply.
  const autoOffer = !!(deps.autoPriceOffer && brand.priceOffer
    && (await store.countUserMessagesSince(conv.id, new Date(0))) === 1
    && !(await store.hasMessageSince(conv.id, 'system', PRICE_OFFER_MARKER, weekAgo)));
  const history = toHistory(await store.recentMessages(conv.id, deps.historyTurns));
  let system = deps.systemPromptFor(brand.key);
  if (autoOffer) system += `\n\nЭнэ бол харилцагчийн анхны мессеж. Таны хариултын дараа үнийн саналын 11 зураг автоматаар илгээгдэнэ: хариултдаа үүнийг нэг өгүүлбэрээр дурд, send_price_offer дуудах шаардлагагүй.`;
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
      let sent = 0;
      try {
        for (const f of priceOfferFiles(deps.assetsDir)) { await deps.messenger.sendImageFile(ev.page_id, ev.psid, f); sent++; }
      } catch (e) {
        console.error('[bot] price offer images failed after', sent, e.message);
        await notify.send(`⚠️ Үнийн саналын зураг илгээж чадсангүй (${who}), ${sent}/11 явсан: ${e.message}`);
      }
      if (sent) await store.addMessage(conv.id, 'system', PRICE_OFFER_MARKER);
      result.imagesSent = sent;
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
