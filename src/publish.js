// Publishing primitives for one Page. Each returns a plain object describing the result.
import { gget, gpost, gdelete, ruploadFromUrl, sleep } from './graph.js';
import { getPageToken } from './db.js';
import { unix } from './time.js';

const MIN_SCHEDULE_SEC = 10 * 60; // Meta: at least 10 minutes ahead
const MAX_SCHEDULE_SEC = 29 * 24 * 3600; // keep inside Meta's ~30 day window

export function checkScheduleWindow(date) {
  const delta = unix(date) - unix(new Date());
  if (delta < MIN_SCHEDULE_SEC) throw new Error('Нийтлэх цаг одооноос дор хаяж 10 минутын дараа байх ёстой.');
  if (delta > MAX_SCHEDULE_SEC) throw new Error('Нийтлэх цаг 29 хоногоос хэтрэхгүй байх ёстой.');
}

// ---------- Feed posts (text / link / photos / video) ----------
export async function publishPost(pageId, { message, link, imageUrls = [], videoUrl, title, scheduledAt }) {
  const token = await getPageToken(pageId);
  const sched = scheduledAt
    ? { published: false, scheduled_publish_time: unix(scheduledAt) }
    : {};

  if (videoUrl) {
    const r = await gpost(`${pageId}/videos`, token, {
      file_url: videoUrl, description: message, title, ...sched,
    }, { video: true });
    return { type: 'video', video_id: r.id, scheduled: !!scheduledAt };
  }

  if (imageUrls.length === 1 && !scheduledAt) {
    const r = await gpost(`${pageId}/photos`, token, { url: imageUrls[0], caption: message });
    return { type: 'photo', post_id: r.post_id || r.id, photo_id: r.id };
  }

  const attached = [];
  for (const url of imageUrls) {
    // Unpublished photos, attached to one feed post. temporary=true is required for scheduled posts.
    const p = await gpost(`${pageId}/photos`, token, {
      url, published: false, temporary: scheduledAt ? true : undefined,
    });
    attached.push({ media_fbid: p.id });
  }
  const params = { message, link, ...sched };
  attached.forEach((a, i) => { params[`attached_media[${i}]`] = a; });
  const r = await gpost(`${pageId}/feed`, token, params);
  return { type: imageUrls.length ? 'photos' : link ? 'link' : 'text', post_id: r.id, scheduled: !!scheduledAt };
}

// ---------- Reels ----------
async function waitForVideo(videoId, token, { timeoutMs = 180_000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const s = await gget(videoId, token, { fields: 'status' });
    const st = s.status || {};
    if (st.video_status === 'error' || st.processing_phase?.status === 'error') {
      throw new Error(`Video processing failed: ${JSON.stringify(st.processing_phase?.error || st)}`);
    }
    if (st.uploading_phase?.status === 'complete') return st;
    await sleep(3000);
  }
  throw new Error('Timed out waiting for the video upload to complete.');
}

export async function publishReel(pageId, { videoUrl, description, scheduledAt }) {
  const token = await getPageToken(pageId);
  const start = await gpost(`${pageId}/video_reels`, token, { upload_phase: 'start' });
  const videoId = start.video_id;
  await ruploadFromUrl(start.upload_url, token, videoUrl);
  await waitForVideo(videoId, token);
  const finish = await gpost(`${pageId}/video_reels`, token, {
    upload_phase: 'finish',
    video_id: videoId,
    video_state: scheduledAt ? 'SCHEDULED' : 'PUBLISHED',
    scheduled_publish_time: scheduledAt ? unix(scheduledAt) : undefined,
    description,
  });
  return { type: 'reel', video_id: videoId, success: finish.success !== false, scheduled: !!scheduledAt,
    note: 'Meta keeps processing the reel for a few minutes; check with get_video_status.' };
}

export async function videoStatus(pageId, videoId) {
  const token = await getPageToken(pageId);
  return gget(videoId, token, { fields: 'status,permalink_url,description,created_time' });
}

// ---------- Stories (no native scheduling: scheduled ones go through our job queue) ----------
export async function publishStory(pageId, { imageUrl, videoUrl }) {
  const token = await getPageToken(pageId);
  if (imageUrl) {
    const photo = await gpost(`${pageId}/photos`, token, { url: imageUrl, published: false });
    const r = await gpost(`${pageId}/photo_stories`, token, { photo_id: photo.id });
    return { type: 'photo_story', post_id: r.post_id, success: r.success !== false };
  }
  if (videoUrl) {
    const start = await gpost(`${pageId}/video_stories`, token, { upload_phase: 'start' });
    await ruploadFromUrl(start.upload_url, token, videoUrl);
    await waitForVideo(start.video_id, token);
    const r = await gpost(`${pageId}/video_stories`, token, { upload_phase: 'finish', video_id: start.video_id });
    return { type: 'video_story', video_id: start.video_id, post_id: r.post_id, success: r.success !== false };
  }
  throw new Error('A story needs image_url or video_url.');
}

// ---------- Reading / managing ----------
export async function listPosts(pageId, { limit = 10 } = {}) {
  const token = await getPageToken(pageId);
  const r = await gget(`${pageId}/posts`, token, {
    fields: 'id,message,created_time,permalink_url,status_type,shares,reactions.summary(true).limit(0),comments.summary(true).limit(0)',
    limit,
  });
  return (r.data || []).map((p) => ({
    id: p.id,
    created_time: p.created_time,
    message: p.message?.slice(0, 200),
    type: p.status_type,
    url: p.permalink_url,
    reactions: p.reactions?.summary?.total_count ?? 0,
    comments: p.comments?.summary?.total_count ?? 0,
    shares: p.shares?.count ?? 0,
  }));
}

/** One published post as a boost needs it: its whole text, and the id Meta promotes it by. */
export async function postForBoost(pageId, postId) {
  const p = await gget(postId, await getPageToken(pageId), { fields: 'id,message,permalink_url,full_picture,is_published,is_eligible_for_promotion,promotable_id' });
  return { id: p.id, promoteId: p.promotable_id || p.id, text: p.message || '', url: p.permalink_url || null, image: p.full_picture || null, published: p.is_published !== false, eligible: p.is_eligible_for_promotion };
}

export async function listScheduledOnMeta(pageId) {
  const token = await getPageToken(pageId);
  const r = await gget(`${pageId}/scheduled_posts`, token, {
    fields: 'id,message,scheduled_publish_time,created_time', limit: 50,
  });
  return r.data || [];
}

export async function deletePost(pageId, postId) {
  const token = await getPageToken(pageId);
  return gdelete(postId, token);
}

export async function pageInsights(pageId, { metrics, period = 'day', since, until }) {
  const token = await getPageToken(pageId);
  const r = await gget(`${pageId}/insights`, token, {
    metric: metrics.join(','), period, since, until,
  });
  return (r.data || []).map((m) => ({
    metric: m.name, period: m.period, title: m.title,
    values: (m.values || []).map((v) => ({ end_time: v.end_time, value: v.value })),
  }));
}

export async function postInsights(pageId, postId, metrics) {
  const token = await getPageToken(pageId);
  const r = await gget(`${postId}/insights`, token, { metric: metrics.join(',') });
  return (r.data || []).map((m) => ({ metric: m.name, value: m.values?.[0]?.value }));
}

export async function listComments(pageId, objectId, { limit = 25 } = {}) {
  const token = await getPageToken(pageId);
  const r = await gget(`${objectId}/comments`, token, {
    fields: 'id,from,message,created_time,comment_count,can_reply_privately',
    order: 'reverse_chronological', limit,
  });
  return r.data || [];
}

export async function replyComment(pageId, commentId, message) {
  const token = await getPageToken(pageId);
  return gpost(`${commentId}/comments`, token, { message });
}
