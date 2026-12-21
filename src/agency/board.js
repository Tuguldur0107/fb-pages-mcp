// A read-only snapshot of the agency for quick views (the phone page on claude.ai): every agent's
// desk, how much each finished lately, recent changes, and recent drafts with small thumbnails.
// The thumbnails are data: URIs because pages that read this cannot load remote images.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { AGENTS, AGENT_STATUSES, ACTIVE_PHASE } from './office.js';
import { DRAFT_STATUSES } from './drafts.js';

const THUMB_W = 240;
const cache = new Map();

/** Small JPEG data: URI of a poster. readImage(url) -> Buffer. Cached by URL; null if it can't be read. */
export async function thumbnail(url, readImage) {
  if (cache.has(url)) return cache.get(url);
  let uri = null;
  try {
    const img = await loadImage(await readImage(url));
    const h = Math.round((img.height / img.width) * THUMB_W);
    const c = createCanvas(THUMB_W, h);
    c.getContext('2d').drawImage(img, 0, 0, THUMB_W, h);
    uri = `data:image/jpeg;base64,${(await c.encode('jpeg', 72)).toString('base64')}`;
  } catch { uri = null; }
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  cache.set(url, uri);
  return uri;
}

/** Reads our own /media/ posters from disk, anything else over https. */
export function mediaReader({ baseUrl, mediaDir, fetchImage }) {
  const prefix = `${baseUrl}/media/`;
  return (url) => (url.startsWith(prefix) ? fs.readFile(path.join(mediaDir, path.basename(url.slice(prefix.length)))) : fetchImage(url));
}

/** First frame of a reel as a small JPEG data: URI. frameOf(url) -> JPEG Buffer. Cached; null on failure. */
export async function videoThumbnail(url, frameOf) {
  const key = `video:${url}`;
  if (cache.has(key)) return cache.get(key);
  let uri = null;
  try { uri = await thumbnail(key, async () => frameOf(url)); } catch { uri = null; }
  cache.set(key, uri);
  return uri;
}

export async function buildBoard({ office, drafts, pageName = () => null, readImage, frameOf = null, draftLimit = 8, logLimit = 20 }) {
  const [rows, log, done, list, pending] = await Promise.all([
    office.list(), office.log(logLimit), office.doneCounts ? office.doneCounts() : {}, drafts.list({ limit: draftLimit }), drafts.countPending(),
  ]);
  const by = new Map(rows.map((x) => [x.agent, x]));
  const name = new Map(AGENTS.map((a) => [a.key, a.name]));
  const agents = AGENTS.map((a) => {
    const v = by.get(a.key);
    let status = v && AGENT_STATUSES[v.status] ? v.status : 'idle';
    if (a.key === 'support' && !v) status = 'working';
    const d = done[a.key] || {};
    return {
      key: a.key, name: a.name, role: a.role, phase: a.phase, active: a.phase <= ACTIVE_PHASE || Boolean(v),
      status, status_label: AGENT_STATUSES[status], task: v?.task || (a.key === 'support' && !v ? 'Messenger чат, комментод хариулж байна' : null),
      note: v?.note || null, progress: Number.isFinite(v?.progress) ? v.progress : null, draft_id: v?.draft_id || null,
      updated_at: v?.updated_at || null, done_7d: d.week || 0, done_30d: d.month || 0,
    };
  });
  const now = Date.now();
  const recent = await Promise.all(list.map(async (x) => {
    const scheduled = x.status === 'published' && x.result?.scheduled && x.schedule_at && new Date(x.schedule_at).getTime() > now;
    const first = (x.image_urls || [])[0];
    return {
      id: x.id, page: pageName(x.page_id) || x.brand || x.page_id, brand: x.brand, status: scheduled ? 'scheduled' : x.status,
      status_label: scheduled ? 'Товлогдсон' : x.status === 'published' ? 'Нийтэлсэн' : DRAFT_STATUSES[x.status] || x.status,
      schedule_at: x.schedule_at, critic_score: x.critic?.score ?? null, caption: String(x.caption || '').slice(0, 280),
      kind: x.video_url ? 'reel' : 'post', images: (x.image_urls || []).length,
      thumb: x.video_url ? (frameOf ? await videoThumbnail(x.video_url, frameOf) : null) : first && readImage ? await thumbnail(first, readImage) : null,
      decided_by: x.decided_by || null, note: x.note || null, created_at: x.created_at,
    };
  }));
  return {
    generated_at: new Date().toISOString(), pending_approvals: pending, agents,
    log: log.map((x) => ({ agent: x.agent, name: name.get(x.agent) || x.agent, status: x.status, status_label: AGENT_STATUSES[x.status] || x.status, task: x.task, at: x.created_at })),
    drafts: recent,
  };
}

const previews = new Map();

/**
 * One draft in full for a detail view: whole caption, idea, critic notes, the owner's decision, the
 * poster(s) as 1080 px JPEG data: URIs, and for a reel a small MP4 preview as base64 (pages cannot
 * load remote media). readImage(url) -> Buffer; previewOf(url) -> MP4 Buffer.
 */
export async function draftDetail({ drafts, id, pageName = () => null, readImage, previewOf = null }) {
  const x = await drafts.get(id);
  if (!x) throw new Error(`No draft #${id}.`);
  const now = Date.now();
  const scheduled = x.status === 'published' && x.result?.scheduled && x.schedule_at && new Date(x.schedule_at).getTime() > now;
  const images = [];
  for (const url of (x.image_urls || []).slice(0, 4)) {
    let uri = null;
    try {
      const img = await loadImage(await readImage(url));
      const w = Math.min(1080, img.width);
      const c = createCanvas(w, Math.round((img.height / img.width) * w));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      uri = `data:image/jpeg;base64,${(await c.encode('jpeg', 82)).toString('base64')}`;
    } catch { uri = null; }
    images.push(uri);
  }
  let video = null;
  if (x.video_url && previewOf) {
    if (!previews.has(x.video_url)) {
      try { previews.set(x.video_url, (await previewOf(x.video_url)).toString('base64')); } catch { previews.set(x.video_url, null); }
      if (previews.size > 20) previews.delete(previews.keys().next().value);
    }
    const b64 = previews.get(x.video_url);
    video = b64 ? { mime: 'video/mp4', base64: b64 } : null;
  }
  return {
    id: x.id, page: pageName(x.page_id) || x.brand || x.page_id, brand: x.brand, kind: x.video_url ? 'reel' : 'post',
    status: scheduled ? 'scheduled' : x.status,
    status_label: scheduled ? 'Товлогдсон' : x.status === 'published' ? 'Нийтэлсэн' : DRAFT_STATUSES[x.status] || x.status,
    schedule_at: x.schedule_at, caption: x.caption, idea: x.idea || null,
    critic: x.critic ? { score: x.critic.score ?? null, notes: x.critic.notes || null } : null,
    decided_by: x.decided_by || null, decided_at: x.decided_at || null, note: x.note || null, error: x.error || null,
    created_at: x.created_at, images, video,
  };
}
