// MCP tools for the content studio. Agents can plan, render posters, report their status and
// submit drafts; nothing here publishes. Publishing happens only when the owner approves a draft
// in /admin/approvals.
import { z } from 'zod';
import { config } from '../config.js';
import { parseTime, fmtLocal } from '../time.js';
import { playbook } from './playbook.js';
import { renderPoster, fetchImage, SIZES, TEMPLATES } from './poster.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BRAND_KITS, brandKitForPage, PRODUCTS, PRODUCT_DIR } from './brandkit.js';
import { DRAFT_STATUSES } from './drafts.js';
import { AGENT_KEYS, AGENT_STATUSES } from './office.js';
import { isImprove } from './ops.js';
import { approvals, draftStore, officeStore, savePoster, opsStore, opsAgents, talkStore, studyStore, taskStore, chatStore, boosts } from './index.js';
import { MAX_DAYS, usd } from './boosts.js';
import { buildBoard, draftDetail, mediaReader } from './board.js';
import { videoFrames, previewVideo } from '../media.js';
import { createAutolog } from './autolog.js';

export function registerAgencyTools(server, { wrap, resolvePages }) {
  const autolog = createAutolog(officeStore);
  server.registerTool('agency_playbook', {
    title: 'Content studio playbook',
    description: 'The poster team\'s roles (Санаачлагч, Копирайтер, Дизайнер, Постер эвлүүлэгч, Шүүмжлэгч), pipeline, hard rules, brand kits and the critic checklist. Read it before planning or making any Chipmo or Entry post.',
    inputSchema: { brand: z.enum(Object.keys(BRAND_KITS)).optional().describe('Brand; omit for all brands') },
    annotations: { readOnlyHint: true },
  }, async ({ brand }) => ({ content: [{ type: 'text', text: playbook(brand) }] }));

  server.registerTool('render_poster', {
    title: 'Render a branded poster',
    description: `Composes a poster PNG from a brand template, an optional background photo (e.g. a Higgsfield image URL) and Mongolian text, hosts it at a public URL and returns the image so it can be reviewed. Templates: hero (photo + big headline), offer (product, bullets, price badge), tips (numbered list). Sizes: ${Object.keys(SIZES).join(', ')}. Does not publish anything.`,
    inputSchema: {
      brand: z.enum(Object.keys(BRAND_KITS)),
      template: z.enum(TEMPLATES).default('hero'),
      size: z.enum(Object.keys(SIZES)).default('4:5'),
      headline: z.string().min(1).max(120),
      subhead: z.string().max(220).optional(),
      bullets: z.array(z.string().max(140)).max(6).optional(),
      cta: z.string().max(40).optional().describe('Button text, e.g. "Үнийн санал авах"'),
      badge: z.string().max(28).optional().describe('Small corner label, e.g. "Шинэ" or a price'),
      footer: z.string().max(80).optional().describe('Bottom line; defaults to the brand contact line'),
      image_url: z.string().url().optional().describe('https URL of the background photo'),
      product: z.enum(Object.keys(PRODUCTS)).optional().describe(`Use a Chipmo product photo instead of image_url (no credits): ${Object.entries(PRODUCTS).map(([k, v]) => `${k} = ${v}`).join(', ')}`),
      image_fit: z.enum(['contain', 'cover']).default('contain').describe('offer template only: contain keeps a product photo whole on a white panel; cover fills the box (scenes)'),
      return_image: z.boolean().default(true).describe('Also return the PNG so the critic can look at it'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    try {
      if (a.product && a.image_url) throw new Error('Give either product or image_url, not both.');
      const image = a.product ? await fs.readFile(path.join(PRODUCT_DIR, `${a.product}.png`)) : a.image_url ? await fetchImage(a.image_url) : null;
      const png = await renderPoster({ ...a, imageFit: a.image_fit, image });
      const url = await savePoster(png);
      const [w, h] = SIZES[a.size];
      const content = [{ type: 'text', text: JSON.stringify({ url, width: w, height: h, bytes: png.length }, null, 2) }];
      if (a.return_image) content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
      return { content };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] };
    }
  });

  server.registerTool('submit_for_approval', {
    title: 'Submit a post for the owner\'s approval',
    description: 'Puts a finished post (caption + poster URLs) or reel (caption + video_url) in the approval queue at /admin/approvals and sends a Telegram alert. It is NOT published: the owner reviews, may edit the caption or time, and approves or rejects it. Requires the critic\'s review (score 7+, and people_mongolian, brand_ok, facts_checked all true).',
    inputSchema: {
      page: z.string().describe('Page id or name (one page)'),
      caption: z.string().min(1).max(5000),
      image_urls: z.array(z.string().url()).max(10).optional().describe('Poster URLs from render_poster'),
      video_url: z.string().url().optional().describe('For a reel: the finished 9:16 MP4 from compose_video (then no image_urls). Approving it publishes or schedules a Reel.'),
      schedule_at: z.string().optional().describe(`Suggested time, e.g. "2026-12-22 20:00" (${config.defaultTz} if no offset). The owner can change it.`),
      idea: z.string().max(1000).optional().describe('The strategist\'s idea: goal, hook, why now'),
      critic: z.object({
        score: z.number().min(1).max(10),
        people_mongolian: z.boolean().describe('Every person shown is Mongolian, or no person is shown'),
        brand_ok: z.boolean(),
        facts_checked: z.boolean().describe('Prices, numbers and claims checked against the knowledge base'),
        voice_ok: z.boolean().optional().describe('Reels only: the Mongolian voiceover is clear and correct, subtitles match it, and video_frames showed no distorted people, hands or fake text'),
        silent: z.boolean().optional().describe('Reels only: there is no voiceover, and the reel is understood from its on-screen text alone'),
        notes: z.string().max(1000).optional(),
      }),
    },
    annotations: { destructiveHint: false },
  }, wrap(async (a) => {
    const [p] = await resolvePages([a.page]);
    const scheduleAt = parseTime(a.schedule_at);
    const d = await approvals.submit({
      pageId: p.id, pageName: p.name, brand: brandKitForPage(p.id)?.key, caption: a.caption, imageUrls: a.image_urls || [], videoUrl: a.video_url || null,
      scheduleAt, scheduleAtLabel: scheduleAt ? fmtLocal(scheduleAt) : '', idea: a.idea, critic: a.critic, createdBy: 'Контент студи',
    });
    await autolog.submitted(d, { reel: !!a.video_url });
    return { draft_id: d.id, status: d.status, page: p.name, review_at: `${config.baseUrl}/admin/approvals`, note: 'Waiting for the owner\'s approval. Not published.' };
  }));

  server.registerTool('agency_board', {
    title: 'Agency board snapshot',
    description: 'Read-only snapshot of the AI agency: every agent\'s desk (status, current task, progress, last update, steps finished in 7 and 30 days), the latest status changes, and recent drafts with page, status (pending, scheduled, published, rejected), time, critic score and a small JPEG thumbnail as a data: URI. Changes nothing.',
    inputSchema: { drafts: z.number().int().min(0).max(20).optional().describe('How many recent drafts (default 8)') },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ drafts = 8 }) => {
    const pages = await resolvePages(['all']).catch(() => []);
    const names = new Map(pages.map((p) => [p.id, p.name]));
    return buildBoard({
      office: officeStore, drafts: draftStore, draftLimit: drafts, pageName: (id) => names.get(id),
      readImage: mediaReader({ baseUrl: config.baseUrl, mediaDir: config.mediaDir, fetchImage }),
      frameOf: async (url) => (await videoFrames(url, { count: 1, width: 360 })).frames[0].jpeg,
    });
  }));

  server.registerTool('draft_detail', {
    title: 'One draft in full',
    description: 'Read-only: one draft (post or reel) with the whole caption, idea, critic score and notes, status, time and the owner\'s decision, plus the poster(s) as JPEG data: URIs and, for a reel, a small MP4 preview as base64. For quick-view pages that cannot load remote media. Changes nothing.',
    inputSchema: { id: z.number().int().min(1) },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ id }) => {
    const pages = await resolvePages(['all']).catch(() => []);
    const names = new Map(pages.map((p) => [p.id, p.name]));
    return draftDetail({
      drafts: draftStore, id, pageName: (pid) => names.get(pid),
      readImage: mediaReader({ baseUrl: config.baseUrl, mediaDir: config.mediaDir, fetchImage }),
      previewOf: (url) => previewVideo(url),
    });
  }));

  server.registerTool('video_frames', {
    title: 'Look at a video',
    description: 'Returns evenly spaced still frames of a video (e.g. the compose_video result) as images, so the critic can check every person is Mongolian, hands and faces are not distorted, there is no fake text, and subtitles and the logo are readable. Changes nothing.',
    inputSchema: {
      video_url: z.string().url(),
      count: z.number().int().min(1).max(8).optional().describe('How many frames (default 6)'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ video_url: url, count = 6 }) => {
    try {
      const { duration, frames } = await videoFrames(url, { count, width: 540 });
      return { content: [
        { type: 'text', text: JSON.stringify({ duration_s: Number(duration.toFixed(2)), frames: frames.map((f) => Number(f.at.toFixed(2))) }) },
        ...frames.map((f) => ({ type: 'image', data: f.jpeg.toString('base64'), mimeType: 'image/jpeg' })),
      ] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] };
    }
  });

  server.registerTool('list_drafts', {
    title: 'List content drafts',
    description: 'Drafts in the approval queue and their outcome (pending, published, rejected with the owner\'s note, failed).',
    inputSchema: { status: z.enum(Object.keys(DRAFT_STATUSES)).optional(), limit: z.number().int().min(1).max(100).optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ status, limit = 20 }) => ({ drafts: await draftStore.list({ status: status || null, limit }) })));

  server.registerTool('agent_status', {
    title: 'Report an agent\'s status to the office board',
    description: `Updates one agent's desk on /admin/office. Call it when an agent starts a step (working), needs the owner (waiting) or finishes (done). Agents: ${AGENT_KEYS.join(', ')}.`,
    inputSchema: {
      agent: z.enum(AGENT_KEYS),
      status: z.enum(Object.keys(AGENT_STATUSES)),
      task: z.string().max(200).optional().describe('What the agent is doing, in Mongolian'),
      note: z.string().max(300).optional(),
      progress: z.number().int().min(0).max(100).optional(),
      draft_id: z.number().int().optional(),
    },
    annotations: { destructiveHint: false },
  }, wrap(async (a) => {
    await officeStore.setStatus(a.agent, { status: a.status, task: a.task || null, note: a.note || null, progress: a.progress ?? null, draftId: a.draft_id ?? null });
    return { ok: true, board: `${config.baseUrl}/admin/office` };
  }));

  server.registerTool('agent_message', {
    title: 'What one agent tells another',
    description: `Records what one agent actually passes to the next one: the strategist's brief to the copywriter, the critic's corrections to the poster artist, and so on. It is shown on /admin/office (the agent walks over and says it) and kept 90 days. Call it at every hand-over with the real content in one or two Mongolian sentences; never invent a conversation. Submitting a draft already records the idea and the critic's review. Agents: ${AGENT_KEYS.join(', ')}.`,
    inputSchema: {
      from: z.enum(AGENT_KEYS),
      to: z.enum(AGENT_KEYS),
      text: z.string().min(1).max(300).describe('In Mongolian. No phone numbers, customer names or secrets.'),
      draft_id: z.number().int().optional(),
    },
    annotations: { destructiveHint: false },
  }, wrap(async (a) => {
    if (a.from === a.to) throw new Error('from and to must be different agents');
    await talkStore.add({ from: a.from, to: a.to, text: a.text, draftId: a.draft_id ?? null });
    return { ok: true };
  }));

  server.registerTool('agency_insights', {
    title: 'What the ops agents found',
    description: 'Read-only: the analyst\'s latest weekly report (what worked on each page; posts before the Meta app went Live are not counted), open proposals from sales (lead follow-ups) and kb (knowledge additions), the manager\'s last morning report, what agents found while idle, what they told each other in the last 7 days, working changes the owner accepted (accepted_improvements: follow them), and wishes the owner left in the office chat (owner_tasks: do them in this session where you can, then close each with agency_task_done). Read it before planning a week. Changes nothing.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    const [analyst, manager, proposals, accepted, found, talk, wishes] = await Promise.all([
      opsStore.latestReports({ agent: 'analyst', limit: 2 }),
      officeStore.log(5, 'manager'),
      opsStore.listSuggestions({ status: 'pending', limit: 30 }),
      opsStore.listSuggestions({ status: 'done', limit: 100 }),
      studyStore.list({ days: 14 }),
      talkStore.list({ days: 7 }),
      taskStore.list({ open: true, kind: 'note' }),
    ]);
    return {
      analyst: analyst.map((r) => ({ at: r.created_at, period: [r.period_start, r.period_end], text: r.text, pages: r.data?.pages })),
      proposals: proposals.map((x) => ({ id: x.id, agent: x.agent, kind: x.kind, title: x.title, body: x.body, at: x.created_at })),
      manager: manager.map((m) => ({ at: m.created_at, status: m.status, task: m.task })),
      accepted_improvements: accepted.filter(isImprove).map((x) => ({ agent: x.agent, change: x.title, why: x.body })),
      owner_tasks: wishes.map((x) => ({ id: x.id, agent: x.agent, brand: x.brand, text: x.text, at: x.created_at })),
      studies: found.filter((x) => x.status === 'done').map((x) => ({ agent: x.agent, for: x.to_agent, topic: x.topic, finding: x.finding, at: x.finished_at })),
      messages: talk.map((m) => ({ from: m.from_agent, to: m.to_agent, text: m.text, draft_id: m.draft_id, at: m.created_at })),
      board: `${config.baseUrl}/admin/office`,
    };
  }));

  server.registerTool('agency_task_done', {
    title: 'Close a wish the owner left in the chat',
    description: 'Closes one of agency_insights\' owner_tasks after it is really done (or cannot be done), and tells the owner the outcome in that agent\'s chat on /admin/office. Publishes nothing.',
    inputSchema: {
      id: z.number().int().min(1),
      note: z.string().min(1).max(300).describe('What came of it, in one Mongolian sentence, e.g. "Постер #41 болгож зөвшөөрөлд илгээсэн"'),
      draft_id: z.number().int().optional(),
    },
    annotations: { destructiveHint: false },
  }, wrap(async (a) => {
    const wish = (await taskStore.list({ open: true, kind: 'note' })).find((x) => x.id === a.id);
    if (!wish || !(await taskStore.finish(a.id, { status: 'done', result: a.note, draftId: a.draft_id ?? null }))) throw new Error(`No open wish #${a.id}`);
    await chatStore.add({ agent: wish.asked_in || wish.agent, role: 'agent', text: a.note, draftId: a.draft_id ?? null });
    return { ok: true };
  }));

  server.registerTool('propose_boost', {
    title: 'Propose a paid boost to the owner',
    description: 'Puts one published Chipmo or Entry post on the owner\'s desk in /admin/office as a proposed paid boost (goal: people write on Messenger) and sends a Telegram alert. It starts nothing and spends nothing: only the owner can approve, change, decline or stop a boost, in the office. There is no tool for that; never tell anyone a boost runs because it was proposed. Do not propose greetings, puzzles, past events or posts with old prices.',
    inputSchema: {
      page: z.string().describe('Page id or name'),
      post_id: z.string().regex(/^[0-9_]{5,80}$/).describe('Id from list_posts'),
      budget_usd: z.number().min(1).max(1000).describe('For the whole boost: the most it may cost'),
      days: z.number().int().min(1).max(MAX_DAYS),
      age_min: z.number().int().min(18).max(65).optional(),
      age_max: z.number().int().min(18).max(65).optional(),
      reason: z.string().min(1).max(400).describe('Why this post, in Mongolian, one or two sentences with real numbers only'),
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(async (a) => {
    const [p] = await resolvePages([a.page]);
    const b = await boosts.propose({ pageId: p.id, postId: a.post_id, budgetCents: Math.round(a.budget_usd * 100), days: a.days, ageMin: a.age_min, ageMax: a.age_max, reason: a.reason, by: 'analyst' });
    return { boost_id: b.id, status: b.status, most_it_can_cost: usd(b.budget_cents), days: b.days, review_at: `${config.baseUrl}/admin/office`, note: 'Waiting for the owner. Nothing started.' };
  }));

  server.registerTool('list_boosts', {
    title: 'List boosts',
    description: 'Read-only: proposed, running and past boosts with what they spent and how many chats they started, the owner\'s limits, and what is still missing before one can start.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    const v = await boosts.view();
    return { limits: v.limits && { one_boost: usd(v.limits.boostCents), month: usd(v.limits.monthCents) }, used_this_month: usd(v.usedCents), missing: v.missing,
      boosts: v.rows.slice(0, 20).map((b) => ({ id: b.id, page: b.page_name, post_id: b.post_id, text: b.post_text.slice(0, 120), status: b.status, budget: usd(b.budget_cents), days: b.days, spent: b.spend_cents === null ? null : usd(b.spend_cents), reach: b.reach, chats: b.chats, ends: b.end_at, error: b.error })) };
  }));

  server.registerTool('run_ops_agent', {
    title: 'Run an ops agent now',
    description: 'Runs one operations agent now instead of waiting for its schedule: manager (morning report), sales (lead scores, follow-up drafts), analyst (weekly post results), kb (knowledge additions from unanswered questions). It writes proposals for a person and sends the summary to the team Telegram group. It never messages a customer, publishes or changes the knowledge base.',
    inputSchema: { agent: z.enum(['manager', 'sales', 'analyst', 'kb']) },
    annotations: { destructiveHint: false, openWorldHint: true },
  }, wrap(async ({ agent }) => ({ agent, result: await opsAgents.run[agent](), board: `${config.baseUrl}/admin/office/${agent}` })));
}
