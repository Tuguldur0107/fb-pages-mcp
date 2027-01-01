// MCP tool definitions. A fresh McpServer is created per HTTP request (stateless Streamable HTTP).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { listPages, resolvePages, createJob } from './db.js';
import {
  publishPost, publishReel, publishStory, listPosts, listScheduledOnMeta, deletePost,
  pageInsights, postInsights, listComments, replyComment, videoStatus, checkScheduleWindow,
} from './publish.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { composeVideo, ensureMediaDir } from './media.js';
import { renderSubtitle, subtitleProblems } from './agency/subtitles.js';
import { listJobs, cancelJob } from './scheduler.js';
import { parseTime, fmtLocal } from './time.js';
import { config } from './config.js';
import { registerBotTools } from './bot/mcp-tools.js';
import { registerAgencyTools } from './agency/mcp-tools.js';
import { draftStore, officeStore } from './agency/index.js';
import { createAutolog } from './agency/autolog.js';

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] });
const wrap = (fn) => async (args) => { try { return ok(await fn(args)); } catch (e) { return fail(e); } };

const pagesArg = z.array(z.string()).min(1)
  .describe('Pages to act on: page ids or names (partial names work). ["all"] = every connected page.');
const scheduleArg = z.string().optional()
  .describe(`When to publish. ISO time like "2026-12-12 19:00"; without an offset it is read as ${config.defaultTz} (Ulaanbaatar). Omit to publish now.`);

// Run one action on each page; one page failing does not stop the others.
async function forEachPage(refs, fn) {
  const pages = await resolvePages(refs);
  const results = [];
  for (const p of pages) {
    try { results.push({ page: p.name, page_id: p.id, ok: true, ...(await fn(p)) }); }
    catch (e) { results.push({ page: p.name, page_id: p.id, ok: false, error: e.message }); }
  }
  return results;
}

async function onePage(ref) {
  const [p] = await resolvePages([ref]);
  return p;
}

export function buildMcpServer() {
  const server = new McpServer({ name: 'fb-pages', version: '0.1.0' });

  server.registerTool('list_pages', {
    title: 'List connected Facebook Pages',
    description: 'Lists the Facebook Pages this server can publish to (id, name, category). Call this first.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    const pages = await listPages();
    if (!pages.length) return { pages: [], hint: `No pages connected yet. Open ${config.baseUrl}/auth/login?key=<MCP_SECRET> in a browser to connect.` };
    return { pages };
  }));

  server.registerTool('publish_post', {
    title: 'Publish or schedule a feed post',
    description: 'Feed post on one or more Pages: text, link, one or more photos, or a regular (non-reel) video. Media must be public https URLs (e.g. Higgsfield/ElevenLabs results or compose_video output). Scheduling uses Meta\'s native scheduler (10 min to 29 days ahead).',
    inputSchema: {
      pages: pagesArg,
      message: z.string().optional().describe('Post text / caption'),
      link: z.string().url().optional().describe('Link to share (text posts only)'),
      image_urls: z.array(z.string().url()).optional().describe('Photo URLs; several make a multi-photo post'),
      video_url: z.string().url().optional().describe('Video URL for a regular video post (use publish_reel for Reels)'),
      title: z.string().optional().describe('Video title (video posts only)'),
      schedule_at: scheduleArg,
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(async (a) => {
    if (!a.message && !a.link && !a.image_urls?.length && !a.video_url) throw new Error('Nothing to post: give message, link, image_urls or video_url.');
    if (a.video_url && a.image_urls?.length) throw new Error('Use either image_urls or video_url, not both.');
    const scheduledAt = parseTime(a.schedule_at);
    if (scheduledAt) checkScheduleWindow(scheduledAt);
    const results = await forEachPage(a.pages, (p) => publishPost(p.id, {
      message: a.message, link: a.link, imageUrls: a.image_urls || [], videoUrl: a.video_url, title: a.title, scheduledAt,
    }));
    return { scheduled_for: scheduledAt ? fmtLocal(scheduledAt) : 'now', results };
  }));

  server.registerTool('publish_reel', {
    title: 'Publish or schedule a Reel',
    description: 'Publishes a Facebook Reel from a public video URL. Video: 9:16 vertical, 3-90 s, at least 540x960, 24-60 fps, MP4 (compose_video produces this). Scheduling is native (10 min to 29 days ahead).',
    inputSchema: {
      pages: pagesArg,
      video_url: z.string().url(),
      caption: z.string().optional().describe('Reel description incl. hashtags'),
      schedule_at: scheduleArg,
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(async (a) => {
    const scheduledAt = parseTime(a.schedule_at);
    if (scheduledAt) checkScheduleWindow(scheduledAt);
    const results = await forEachPage(a.pages, (p) => publishReel(p.id, {
      videoUrl: a.video_url, description: a.caption, scheduledAt,
    }));
    return { scheduled_for: scheduledAt ? fmtLocal(scheduledAt) : 'now', results };
  }));

  server.registerTool('publish_story', {
    title: 'Publish or schedule a Story',
    description: 'Publishes a Page Story from one public image or video URL (video: 9:16, up to 60 s). Meta has no story scheduling, so a scheduled story is queued here and published by this server at that time (checked every minute).',
    inputSchema: {
      pages: pagesArg,
      image_url: z.string().url().optional(),
      video_url: z.string().url().optional(),
      schedule_at: scheduleArg,
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(async (a) => {
    if (!!a.image_url === !!a.video_url) throw new Error('Give exactly one of image_url or video_url.');
    const runAt = parseTime(a.schedule_at);
    const payload = { imageUrl: a.image_url, videoUrl: a.video_url };
    if (runAt) {
      if (runAt.getTime() < Date.now() + 60_000) throw new Error('Scheduled time must be at least 1 minute ahead.');
      const results = await forEachPage(a.pages, async (p) => ({
        job_id: await createJob({ kind: 'story', pageId: p.id, payload, runAt }),
      }));
      return { scheduled_for: fmtLocal(runAt), results, note: 'Queued. See list_scheduled; cancel with cancel_scheduled.' };
    }
    return { results: await forEachPage(a.pages, (p) => publishStory(p.id, payload)) };
  }));

  server.registerTool('compose_video', {
    title: 'Combine video + voiceover + music',
    description: 'Downloads a video (e.g. from Higgsfield) and mixes in a voiceover (e.g. ElevenLabs) and/or music, re-encodes to Reels-ready MP4 (1080x1920, H.264/AAC, 30 fps) and returns a public URL to pass to publish_reel / publish_story / publish_post. Files are kept 14 days.',
    inputSchema: {
      video_url: z.string().url().optional().describe('One video. Give this or video_urls.'),
      video_urls: z.array(z.string().url()).min(1).max(6).optional().describe('Several clips joined in this order (e.g. three 5-second Higgsfield clips), each fitted to 9:16. Their own audio is dropped. Use instead of video_url.'),
      clips: z.array(z.object({
        url: z.string().url(),
        start: z.number().min(0).optional().describe('Seconds into this clip to start from (default 0)'),
        end: z.number().min(0).optional().describe('Seconds into this clip to stop at (default its end)'),
      })).min(1).max(6).optional().describe('Like video_urls, but each clip can be cut to a part (e.g. only the seconds where the host scans). Use instead of video_url / video_urls.'),
      voice_url: z.string().url().optional(),
      music_url: z.string().url().optional(),
      original_volume: z.number().min(0).max(2).optional().describe('Volume of the video\'s own audio, 0 = mute (default 0). Only set >0 if the video has an audio track.'),
      music_volume: z.number().min(0).max(2).optional().describe('Music volume under the voice (default 0.15)'),
      fit_9x16: z.boolean().optional().describe('Scale/pad to 1080x1920 (default true)'),
      end_with_voice: z.boolean().optional().describe('Loop/cut the video to the voiceover length instead of the video length (default false)'),
      voice_speed: z.number().min(0.8).max(1.5).optional().describe('Speed the voiceover up (or down) without changing its pitch, e.g. 1.15 for a punchier ad read (default 1). Subtitle and overlay times are in the finished video, so divide the voiceover\'s word timings by this number.'),
      overlays: z.array(z.object({
        image_url: z.string().url().describe('PNG (transparent works) or JPG: logo, badge, end card'),
        position: z.enum(['top-left', 'top-center', 'top-right', 'center', 'bottom-left', 'bottom-center', 'bottom-right']).optional(),
        width: z.number().int().min(16).max(1080).optional().describe('Width in px on the 1080x1920 frame; height keeps aspect'),
        start: z.number().min(0).optional().describe('Seconds; default 0'),
        end: z.number().min(0).optional().describe('Seconds; default until the end'),
        margin: z.number().int().min(0).max(400).optional().describe('Distance from the edge in px (default 48)'),
      })).max(8).optional().describe('Real brand images drawn over the video (AI video cannot render logos faithfully)'),
      subtitles: z.array(z.object({
        text: z.string().min(1).max(160),
        start: z.number().min(0),
        end: z.number().min(0),
      })).max(30).optional().describe('Burned-in subtitles (Mongolian works), one short phrase each, in time order. Most people watch reels muted, so the voiceover text should be on screen. At most 3 lines each; split longer text.'),
      subtitle_bottom: z.number().int().min(0).max(900).optional().describe('Distance of subtitles from the bottom edge in px (default 320, above the Reels buttons)'),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  }, wrap(async (a) => {
    if (!a.video_url && !(a.video_urls && a.video_urls.length) && !(a.clips && a.clips.length)) throw new Error('Give video_url, video_urls or clips.');
    for (const c of a.clips || []) if (c.start != null && c.end != null && c.end <= c.start) throw new Error('A clip\'s end must be after its start.');
    const subs = a.subtitles || [];
    const problems = subtitleProblems(subs);
    if (problems.length) throw new Error(problems.join('; '));
    await ensureMediaDir();
    const dir = subs.length ? await fs.mkdtemp(path.join(config.mediaDir, 'tmp-sub-')) : null;
    try {
      const subOverlays = [];
      for (const [i, sub] of subs.entries()) {
        const file = path.join(dir, `s${i}-${crypto.randomUUID()}.png`);
        await fs.writeFile(file, await renderSubtitle(sub.text));
        subOverlays.push({ imagePath: file, position: 'bottom-center', start: sub.start, end: sub.end, margin: a.subtitle_bottom ?? 320 });
      }
      const autolog = createAutolog(officeStore);
      const clipCount = a.clips?.length || a.video_urls?.length || 1;
      await autolog.composeStarted(clipCount);
      const out = await composeVideo({
        videoUrl: a.video_url, videoUrls: a.clips ? a.clips : a.video_urls, voiceUrl: a.voice_url, musicUrl: a.music_url,
        originalVolume: a.original_volume ?? 0, musicVolume: a.music_volume ?? 0.15,
        fit9x16: a.fit_9x16 ?? true, endWithVoice: a.end_with_voice ?? false,
        voiceSpeed: a.voice_speed ?? 1,
        overlays: [...(a.overlays || []).map((o) => ({
          imageUrl: o.image_url, position: o.position, width: o.width, start: o.start, end: o.end, margin: o.margin,
        })), ...subOverlays],
      }).catch(async (e) => { await autolog.composeFailed(e.message); throw e; });
      await autolog.composeDone(out.url);
      return out;
    } finally {
      if (dir) await fs.rm(dir, { recursive: true, force: true });
    }
  }));

  server.registerTool('list_posts', {
    title: 'List recent posts',
    description: 'Recent posts of one Page with reactions, comments and shares counts.',
    inputSchema: { page: z.string(), limit: z.number().int().min(1).max(100).optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    return { page: p.name, posts: await listPosts(p.id, { limit: a.limit ?? 10 }) };
  }));

  server.registerTool('list_scheduled', {
    title: 'List scheduled content',
    description: 'Shows scheduled content: the local queue (stories) and posts scheduled natively on Meta. Optionally filter to one page.',
    inputSchema: {
      page: z.string().optional(),
      include_history: z.boolean().optional().describe('Also show done/failed/cancelled queue jobs'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const pages = a.page ? [await onePage(a.page)] : await listPages();
    const ids = new Set(pages.map((p) => p.id));
    const jobs = (await listJobs({ status: a.include_history ? null : 'pending' }))
      .filter((j) => ids.has(j.page_id))
      .map((j) => ({ job_id: j.id, kind: j.kind, page: j.page_name, run_at: fmtLocal(new Date(j.run_at)), status: j.status, error: j.error || undefined }));
    const meta = [];
    for (const p of pages) {
      try {
        for (const s of await listScheduledOnMeta(p.id)) {
          meta.push({ page: p.name, post_id: s.id, message: s.message?.slice(0, 120), publish_at: s.scheduled_publish_time ? fmtLocal(new Date(s.scheduled_publish_time * 1000)) : undefined });
        }
      } catch (e) { meta.push({ page: p.name, error: e.message }); }
    }
    return { queue: jobs, meta_scheduled_posts: meta, note: 'Scheduled reels appear in Meta Business Suite > Planner.' };
  }));

  server.registerTool('cancel_scheduled', {
    title: 'Cancel a queued item',
    description: 'Cancels a pending job from the local queue (job_id from list_scheduled). For a post scheduled on Meta use delete_post with its post_id.',
    inputSchema: { job_id: z.number().int() },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => cancelJob(a.job_id)));

  server.registerTool('delete_post', {
    title: 'Delete a post',
    description: 'Permanently deletes a post, video or scheduled post from a Page. Ask the user to confirm first.',
    inputSchema: { page: z.string(), post_id: z.string() },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    let out;
    try {
      out = await deletePost(p.id, a.post_id);
    } catch (e) {
      // Already gone on Facebook: still clear its draft below; any other error stops here.
      if (!/does not exist|cannot be loaded|Unsupported delete request/i.test(String(e.message))) throw e;
      out = { success: true, already_deleted: true };
    }
    // Keep the approval queue and the agency board honest about posts removed here.
    const drafts_updated = await draftStore.markRemoved(a.post_id).catch(() => 0);
    return drafts_updated ? { ...out, drafts_updated } : out;
  }));

  server.registerTool('get_video_status', {
    title: 'Check reel/video processing',
    description: 'Upload, processing and publishing status of a reel or video, plus its link once live.',
    inputSchema: { page: z.string(), video_id: z.string() },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    return videoStatus(p.id, a.video_id);
  }));

  server.registerTool('get_page_insights', {
    title: 'Page insights',
    description: 'Page-level metrics from Meta Insights. Metric names follow Meta\'s Page Insights docs; if Meta rejects one, the error says so.',
    inputSchema: {
      page: z.string(),
      metrics: z.array(z.string()).optional().describe('Default: page_post_engagements, page_media_view, page_follows'),
      period: z.enum(['day', 'week', 'days_28']).optional(),
      since: z.string().optional().describe('YYYY-MM-DD'),
      until: z.string().optional().describe('YYYY-MM-DD'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    return { page: p.name, insights: await pageInsights(p.id, {
      metrics: a.metrics?.length ? a.metrics : ['page_post_engagements', 'page_media_view', 'page_follows'],
      period: a.period ?? 'day', since: a.since, until: a.until,
    }) };
  }));

  server.registerTool('get_post_insights', {
    title: 'Post insights',
    description: 'Metrics for one post (post_id from list_posts). For simple counts list_posts is enough.',
    inputSchema: {
      page: z.string(),
      post_id: z.string(),
      metrics: z.array(z.string()).optional().describe('Default: post_media_view, post_clicks, post_reactions_by_type_total'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    return postInsights(p.id, a.post_id, a.metrics?.length ? a.metrics : ['post_media_view', 'post_clicks', 'post_reactions_by_type_total']);
  }));

  server.registerTool('list_comments', {
    title: 'List comments',
    description: 'Latest comments on a post (or replies under a comment).',
    inputSchema: { page: z.string(), object_id: z.string().describe('Post id or comment id'), limit: z.number().int().min(1).max(100).optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    return listComments(p.id, a.object_id, { limit: a.limit ?? 25 });
  }));

  server.registerTool('reply_comment', {
    title: 'Reply to a comment',
    description: 'Replies publicly to a comment as the Page. Show the reply to the user before sending.',
    inputSchema: { page: z.string(), comment_id: z.string(), message: z.string().min(1) },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(async (a) => {
    const p = await onePage(a.page);
    return replyComment(p.id, a.comment_id, a.message);
  }));

  registerBotTools(server, { wrap, resolvePages });
  registerAgencyTools(server, { wrap, resolvePages });

  return server;
}
