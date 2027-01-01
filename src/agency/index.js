// Wires the content studio (poster team + approval queue) to the database, Meta and Telegram.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { pool, listPages } from '../db.js';
import { config } from '../config.js';
import { publishPost, publishReel, checkScheduleWindow, listPosts, postInsights, listScheduledOnMeta, postForBoost } from '../publish.js';
import { publicUrl, imageThumb, framesFromFile } from '../media.js';
import { botNotify, botStore } from '../bot/index.js';
import { createDraftStore, createApprovals } from './drafts.js';
import { createOfficeStore, settleManager, AGENTS } from './office.js';
import { createOpsStore, createOpsAgents } from './ops.js';
import { createTalkStore } from './talk.js';
import { createStudyStore, createStudies } from './study.js';
import { createTextLlm } from './llm.js';
import { createChatStore, createChats } from './chat.js';
import { createTaskStore, createWorker } from './tasks.js';
import { createMaker } from './maker.js';
import { createAutolog } from './autolog.js';
import { renderReel } from './reel.js';
import { renderPoster } from './poster.js';
import { costUsd } from '../bot/pricing.js';
import { brandForPage, BRANDS } from '../bot/brands.js';
import { loadKb } from '../bot/prompt.js';
import { encrypt, decrypt } from '../crypto.js';
import { createAds } from '../ads.js';
import { createBoostStore, createBoosts } from './boosts.js';

export const draftStore = createDraftStore(pool);
export const approvals = createApprovals({
  drafts: draftStore,
  publish: (pageId, p) => (p.videoUrl
    ? publishReel(pageId, { videoUrl: p.videoUrl, description: p.message, scheduledAt: p.scheduledAt })
    : publishPost(pageId, p)),
  checkWindow: checkScheduleWindow,
  notify: botNotify,
  adminUrl: config.baseUrl,
  onDecided: () => settleManager({ office: officeStore, drafts: draftStore }),
});

/** Saves PNG bytes under the public media folder and returns the https URL Meta can fetch. */
export async function savePoster(buf) {
  const file = path.join(config.mediaDir, `${crypto.randomUUID()}.png`);
  await fs.writeFile(file, buf);
  return publicUrl(file);
}

export const officeStore = createOfficeStore(pool);

// The office asks for these every few seconds, so answers are kept for a while. A failed call is not kept.
function remember(fn, { ms, max = 200 }) {
  const kept = new Map();
  return (key) => {
    const hit = kept.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.value;
    const value = Promise.resolve(fn(key));
    kept.delete(key);
    kept.set(key, { at: Date.now(), value });
    if (kept.size > max) kept.delete(kept.keys().next().value);
    value.catch(() => { if (kept.get(key)?.value === value) kept.delete(key); });
    return value;
  };
}
export const officeScheduled = remember((pageId) => (BRAND_PAGE_IDS.has(pageId) ? listScheduledOnMeta(pageId) : []), { ms: 5 * 60_000 });
export const officeThumb = remember((url) => imageThumb(url), { ms: 7 * 86_400_000 });

// ---------- Operations agents: sales, analyst, kb and the manager's morning report ----------

export const opsStore = createOpsStore(pool);

// Plain text from Claude for the ops agents; null (rules only) when no API key is set.
function opsLlm() {
  if (!config.bot.anthropicKey) return null;
  const client = new Anthropic({ apiKey: config.bot.anthropicKey });
  return createTextLlm({
    create: (body) => client.messages.create(body),
    defaultModel: config.agencyOps.model,
    async saveUsage(purpose, model, usage) {
      await pool.query(`INSERT INTO agency_ai_usage (purpose, model, input_tokens, output_tokens) VALUES ($1,$2,$3,$4)`, [purpose, model, usage.input_tokens || 0, usage.output_tokens || 0])
        .catch((e) => console.error('[agency/ops] usage not saved:', e.message));
      console.log(`[agency/ops] ${purpose}: ${model} in ${usage.input_tokens} out ${usage.output_tokens}`);
    },
  });
}

// Brand pages only (Chipmo2/3 are unrelated empty pages and are left out).
const BRAND_PAGE_IDS = new Set(['103941191433888', '1311047612094128']);

export const talkStore = createTalkStore(pool);
const llm = opsLlm();
const brandPages = async () => (await listPages()).filter((p) => BRAND_PAGE_IDS.has(p.id)).map((p) => ({ ...p, brand: brandForPage(p.id)?.key || null }));
const brandKb = async (brand) => (BRANDS[brand] ? loadKb(BRANDS[brand].kbDir) : '');
async function pagePosts(pageId) {
  const posts = await listPosts(pageId, { limit: 25 });
  for (const p of posts) {
    const m = await postInsights(pageId, p.id, ['post_media_view', 'post_clicks']).catch(() => []);
    p.views = m.find((x) => x.metric === 'post_media_view')?.value ?? null;
    p.clicks = m.find((x) => x.metric === 'post_clicks')?.value ?? 0;
  }
  return posts;
}

// Insights take one call to Meta per post, and a chat asks for them with every message.
const recentPosts = remember(pagePosts, { ms: 15 * 60_000 });

const today = () => { const tz = config.bot.tzOffsetMinutes * 60_000; return new Date(Math.floor((Date.now() + tz) / 86_400_000) * 86_400_000 - tz); };
const sumUsd = (rows) => rows.reduce((s, u) => s + (costUsd(u.model, u.input_tokens, u.output_tokens) || 0), 0);
// The bot answers customers from the same daily limit, so work nobody asked for stops at half of it.
const halfLeft = async () => !(config.bot.dailyCostUsd > 0) || sumUsd(await botStore.usageByModel(today())) < config.bot.dailyCostUsd / 2;
// What the owner's chats, and the reels and posters asked for in them, may cost in a day.
const chatLeft = async () => {
  const { rows } = await pool.query(`SELECT model, sum(input_tokens)::bigint AS input_tokens, sum(output_tokens)::bigint AS output_tokens FROM agency_ai_usage WHERE created_at > $1 AND purpose ~ '^(chat|make|review):' GROUP BY model`, [today()]);
  return sumUsd(rows) < config.agencyOps.chatDailyUsd;
};

export const studyStore = createStudyStore(pool);
export const studies = createStudies({
  studies: studyStore, ops: opsStore, office: officeStore, drafts: draftStore, store: botStore,
  pages: brandPages, posts: recentPosts, kb: brandKb, llm, model: config.agencyOps.studyModel,
  tzOffsetMinutes: config.bot.tzOffsetMinutes, countFrom: config.agencyOps.countFrom,
  canSpend: halfLeft,
});

export const opsAgents = createOpsAgents({
  store: botStore,
  ops: opsStore,
  office: officeStore,
  drafts: draftStore,
  notify: botNotify,
  llm,
  tzOffsetMinutes: config.bot.tzOffsetMinutes,
  countFrom: config.agencyOps.countFrom,
  watchAgents: AGENTS.filter((a) => ['strategist', 'composer', 'critic', 'video'].includes(a.key)).map((a) => [a.key, a.name]),
  pages: brandPages,
  posts: pagePosts,
  scheduled: (pageId) => listScheduledOnMeta(pageId),
  kb: brandKb,
  boostIdea: () => boosts.weekly(),
});

// ---------- The owner's chat with the agents, and the work they take from it ----------
export const chatStore = createChatStore(pool);
export const taskStore = createTaskStore(pool);
const maker = createMaker({
  llm, model: config.agencyOps.studyModel, kb: brandKb, drafts: draftStore, approvals, office: officeStore, talk: talkStore, ops: opsStore, pages: brandPages, scheduled: officeScheduled,
  autolog: createAutolog(officeStore), tzOffsetMinutes: config.bot.tzOffsetMinutes,
  async reel(script) {
    const { file } = await renderReel(script, { dir: config.mediaDir });
    const dir = await fs.mkdtemp(path.join(config.mediaDir, 'tmp-'));
    try { return { url: publicUrl(file), frames: (await framesFromFile(file, dir, { count: 8 })).frames.map((f) => f.jpeg) }; } finally { await fs.rm(dir, { recursive: true, force: true }); }
  },
  async poster(opts) { const png = await renderPoster(opts); return { png, url: await savePoster(png) }; },
});
export const worker = createWorker({ tasks: taskStore, chats: chatStore, drafts: draftStore, make: maker.make, report: opsAgents.run, tzOffsetMinutes: config.bot.tzOffsetMinutes, canSpend: halfLeft });
export const chats = createChats({
  llm, model: config.agencyOps.chatModel, chats: chatStore, tasks: taskStore, kick: () => { worker.kick(); }, ops: opsStore, office: officeStore, drafts: draftStore, talk: talkStore,
  records: studies.records, kb: brandKb, tzOffsetMinutes: config.bot.tzOffsetMinutes, canSpend: chatLeft,
});

// ---------- Boosts: proposed by agents, started and stopped only by the owner in the office ----------
export const boosts = createBoosts({
  boosts: createBoostStore(pool, config.bot.tzOffsetMinutes), ads: createAds(), settings: botStore, encrypt, decrypt,
  post: postForBoost, pages: brandPages, posts: recentPosts, kb: brandKb, llm, model: config.agencyOps.studyModel, notify: botNotify,
  tzOffsetMinutes: config.bot.tzOffsetMinutes, adminUrl: config.baseUrl,
});
/** Follows running boosts. Runs even when the other agents are off, because these cost money. */
export function watchBoosts() {
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await boosts.sync(); } catch (e) { console.error('[agency/boosts]', e.message); } finally { busy = false; } };
  setTimeout(tick, 20_000);
  setInterval(tick, 10 * 60_000);
}

export function startOpsAgents() {
  if (!config.agencyOps.enabled) { console.log('[agency/ops] off (AGENCY_OPS=0)'); return; }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const ran = await opsAgents.tick();
      if (ran.length) console.log(`[agency/ops] ran: ${ran.join(', ')}`);
      else if (config.agencyOps.study) {
        const s = await studies.tick();
        if (s) console.log(`[agency/study] ${s.agent}: ${s.status}`);
      }
    } catch (e) { console.error('[agency/ops] tick error', e.message); } finally { busy = false; }
  };
  // Apart from the rest: drawing a reel takes a minute or two and must not hold up the morning report.
  const work = () => (config.agencyOps.reels && llm ? worker.tick() : worker.kick())
    .then(() => settleManager({ office: officeStore, drafts: draftStore })).catch((e) => console.error('[agency/tasks] tick error', e.message));
  setTimeout(tick, 30_000);
  setInterval(tick, config.agencyOps.intervalMs);
  setTimeout(work, 60_000);
  setInterval(work, config.agencyOps.intervalMs);
  console.log(`[agency/ops] on: manager and sales daily 09:00, analyst and kb Mondays 09:00 (${config.defaultTz})`);
  if (llm) console.log(`[agency/tasks] on: chats up to $${config.agencyOps.chatDailyUsd} a day, own reels ${config.agencyOps.reels ? 'every 3 days' : 'off (AGENCY_REELS=0)'}`);
}
