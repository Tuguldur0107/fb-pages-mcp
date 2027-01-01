// Wires the content studio (poster team + approval queue) to the database, Meta and Telegram.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { pool, listPages } from '../db.js';
import { config } from '../config.js';
import { publishPost, publishReel, checkScheduleWindow, listPosts, postInsights, listScheduledOnMeta } from '../publish.js';
import { publicUrl, imageThumb } from '../media.js';
import { botNotify, botStore } from '../bot/index.js';
import { createDraftStore, createApprovals } from './drafts.js';
import { createOfficeStore, AGENTS } from './office.js';
import { createOpsStore, createOpsAgents } from './ops.js';
import { createTalkStore } from './talk.js';
import { createStudyStore, createStudies } from './study.js';
import { costUsd } from '../bot/pricing.js';
import { brandForPage, BRANDS } from '../bot/brands.js';
import { loadKb } from '../bot/prompt.js';

export const draftStore = createDraftStore(pool);
export const approvals = createApprovals({
  drafts: draftStore,
  publish: (pageId, p) => (p.videoUrl
    ? publishReel(pageId, { videoUrl: p.videoUrl, description: p.message, scheduledAt: p.scheduledAt })
    : publishPost(pageId, p)),
  checkWindow: checkScheduleWindow,
  notify: botNotify,
  adminUrl: config.baseUrl,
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
  return {
    async text(system, user, maxTokens, { model = config.agencyOps.model, purpose = 'ops' } = {}) {
      const res = await client.messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] });
      await pool.query(`INSERT INTO agency_ai_usage (purpose, model, input_tokens, output_tokens) VALUES ($1,$2,$3,$4)`, [purpose, model, res.usage?.input_tokens || 0, res.usage?.output_tokens || 0])
        .catch((e) => console.error('[agency/ops] usage not saved:', e.message));
      console.log(`[agency/ops] ${purpose}: ${model} in ${res.usage?.input_tokens} out ${res.usage?.output_tokens}`);
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim() || null;
    },
  };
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

export const studyStore = createStudyStore(pool);
export const studies = createStudies({
  studies: studyStore, ops: opsStore, office: officeStore, drafts: draftStore, store: botStore,
  pages: brandPages, posts: pagePosts, kb: brandKb, llm, model: config.agencyOps.studyModel,
  tzOffsetMinutes: config.bot.tzOffsetMinutes, countFrom: config.agencyOps.countFrom,
  // The bot answers customers from the same daily limit, so idle work stops at half of it.
  async canSpend() {
    if (!(config.bot.dailyCostUsd > 0)) return true;
    const tz = config.bot.tzOffsetMinutes * 60_000;
    const day = new Date(Math.floor((Date.now() + tz) / 86_400_000) * 86_400_000 - tz);
    const spent = (await botStore.usageByModel(day)).reduce((s, u) => s + (costUsd(u.model, u.input_tokens, u.output_tokens) || 0), 0);
    return spent < config.bot.dailyCostUsd / 2;
  },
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
});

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
  setTimeout(tick, 30_000);
  setInterval(tick, config.agencyOps.intervalMs);
  console.log(`[agency/ops] on: manager and sales daily 09:00, analyst and kb Mondays 09:00 (${config.defaultTz})`);
}
