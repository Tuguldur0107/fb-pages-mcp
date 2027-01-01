// Approval queue for the content studio. Agents may only submit drafts; publishing happens when
// the owner approves a draft in /admin/approvals. A draft never goes public any other way.
import { brandKitForPage } from './brandkit.js';

export const DRAFT_STATUSES = {
  pending: 'Хүлээгдэж буй',
  publishing: 'Нийтэлж байна',
  published: 'Батлагдсан',
  rejected: 'Татгалзсан',
  failed: 'Алдаа гарсан',
};
export const MIN_CRITIC_SCORE = 7;

/** True when the critic's notes ask the person to look at something before approving. */
export const criticWarns = (critic) => /анхаар|шалгаагүй|амжаагүй|баталгаагүй|эргэлз|болгоомж|тоглуулж үз/i.test(critic?.notes || '');
const MAX_IMAGES = 10;

export function createDraftStore(pool) {
  const cols = `id::int AS id, page_id, brand, caption, image_urls, video_url, schedule_at, idea, critic, created_by, status,
    decided_by, decided_at, note, result, error, created_at, updated_at`;
  return {
    async create(d) {
      const { rows } = await pool.query(
        `INSERT INTO content_drafts (page_id, brand, caption, image_urls, video_url, schedule_at, idea, critic, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${cols}`,
        [d.pageId, d.brand, d.caption, JSON.stringify(d.imageUrls || []), d.videoUrl || null, d.scheduleAt || null, d.idea || null, d.critic ? JSON.stringify(d.critic) : null, d.createdBy || null],
      );
      return rows[0];
    },
    async get(id) {
      const { rows } = await pool.query(`SELECT ${cols} FROM content_drafts WHERE id=$1`, [id]);
      return rows[0] || null;
    },
    async list({ status = null, limit = 50 } = {}) {
      const { rows } = await pool.query(
        `SELECT ${cols} FROM content_drafts WHERE ($1::text IS NULL OR status=$1)
         ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, COALESCE(schedule_at, created_at) ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT $2`,
        [status, limit],
      );
      return rows;
    },
    async countPending() {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM content_drafts WHERE status='pending'`);
      return rows[0].n;
    },
    // Moves a pending draft to "publishing" exactly once, so two clicks cannot publish twice.
    async claim(id, { caption, scheduleAt, by }) {
      const { rows } = await pool.query(
        `UPDATE content_drafts SET status='publishing', caption=$2, schedule_at=$3, decided_by=$4, decided_at=now(), updated_at=now()
         WHERE id=$1 AND status='pending' RETURNING ${cols}`,
        [id, caption, scheduleAt, by],
      );
      return rows[0] || null;
    },
    async finish(id, { status, result = null, error = null }) {
      await pool.query(`UPDATE content_drafts SET status=$2, result=$3, error=$4, updated_at=now() WHERE id=$1`,
        [id, status, result ? JSON.stringify(result) : null, error]);
    },
    // A scheduled or published post was deleted on Facebook: its draft stops counting as scheduled.
    async markRemoved(postId) {
      const id = String(postId || '');
      if (!id) return 0;
      const r = await pool.query(
        `UPDATE content_drafts SET status='rejected', note=COALESCE(note || ' · ', '') || 'Facebook-ээс устгасан', updated_at=now()
         WHERE status='published' AND (result->>'post_id'=$1 OR result->>'video_id'=$1)`,
        [id],
      );
      return r.rowCount;
    },
    async reject(id, { by, note }) {
      const r = await pool.query(
        `UPDATE content_drafts SET status='rejected', decided_by=$2, decided_at=now(), note=$3, updated_at=now() WHERE id=$1 AND status='pending'`,
        [id, by, note || null],
      );
      return r.rowCount === 1;
    },
  };
}

/** Problems with a draft an agent wants to submit (empty list when it may go to the queue). */
export function draftProblems(d) {
  const p = [];
  if (!d.caption || !String(d.caption).trim()) p.push('caption is required');
  if (String(d.caption || '').length > 5000) p.push('caption is longer than 5000 characters');
  const imgs = d.imageUrls || [];
  if (imgs.length > MAX_IMAGES) p.push(`at most ${MAX_IMAGES} images`);
  if (imgs.some((u) => !/^https:\/\//.test(String(u)))) p.push('image URLs must be https');
  if (d.videoUrl) {
    if (!/^https:\/\//.test(String(d.videoUrl))) p.push('video URL must be https');
    if (imgs.length) p.push('a reel has one video and no images: send video_url or image_urls, not both');
  }
  const c = d.critic;
  if (!c) p.push('critic review is required: run the Шүүмжлэгч step first');
  else {
    if (!(Number(c.score) >= MIN_CRITIC_SCORE)) p.push(`critic score must be at least ${MIN_CRITIC_SCORE}/10; revise the draft and review again`);
    if (c.people_mongolian !== true) p.push('critic must confirm that every person shown is Mongolian (or that no person is shown)');
    if (c.facts_checked !== true) p.push('critic must confirm that prices, numbers and claims were checked against the knowledge base');
    if (c.brand_ok !== true) p.push('critic must confirm that the brand colours, logo and voice are right');
    // silent: made on the server (src/agency/maker.js) without a voice, so there is none to check.
    if (d.videoUrl && c.voice_ok !== true && c.silent !== true) p.push('critic must confirm for a reel that the Mongolian voiceover is clear and correct, the subtitles match it and nothing in the frames is distorted (voice_ok)');
  }
  return p;
}

/**
 * The approve/reject flow, shared by the dashboard and tests.
 * deps: { drafts, publish(pageId, { message, imageUrls, videoUrl, scheduledAt }), checkWindow(date), notify? }
 * A draft with videoUrl is a reel; the publish function decides how to post it.
 */
export function createApprovals({ drafts, publish, checkWindow, notify = null, adminUrl = '', onDecided = async () => {} }) {
  const decided = () => onDecided().catch((e) => console.error('[agency] after a decision:', e.message));
  return {
    async submit(input) {
      const problems = draftProblems(input);
      if (problems.length) throw new Error(`Draft not submitted: ${problems.join('; ')}`);
      const kit = brandKitForPage(input.pageId);
      const d = await drafts.create({ ...input, brand: input.brand || kit?.key || null });
      if (notify) {
        const when = input.scheduleAt ? ` · ${input.scheduleAtLabel || ''}`.trimEnd() : '';
        await notify.send(`${input.videoUrl ? '🎬 Зөвшөөрөл хүлээж буй reel' : '📝 Зөвшөөрөл хүлээж буй пост'} #${d.id} (${kit?.name || input.pageName || input.pageId})${when}\n${String(input.caption).slice(0, 180)}${criticWarns(input.critic) ? '\n⚠️ Critic анхааруулсан, нээж уншаарай.' : ''}`,
          { photo: input.videoUrl ? null : input.imageUrls?.[0] || null, button: adminUrl ? { text: 'Постыг нээх', url: `${adminUrl}/admin/approvals?post=${d.id}` } : null }).catch(() => {});
      }
      return d;
    },
    /** Publishes (or schedules) a pending draft. scheduleAt null = now. */
    async approve(id, { caption, scheduleAt, by }) {
      if (scheduleAt) checkWindow(scheduleAt);
      const d = await drafts.claim(id, { caption, scheduleAt, by });
      if (!d) throw new Error('Энэ пост аль хэдийн шийдэгдсэн байна.');
      try {
        const result = await publish(d.page_id, { message: caption, imageUrls: d.image_urls || [], videoUrl: d.video_url || null, scheduledAt: scheduleAt });
        await drafts.finish(id, { status: 'published', result });
        return { ...d, status: 'published', result };
      } catch (e) {
        await drafts.finish(id, { status: 'failed', error: e.message });
        throw e;
      } finally { await decided(); }
    },
    async reject(id, { by, note }) {
      if (!(await drafts.reject(id, { by, note }))) throw new Error('Энэ пост аль хэдийн шийдэгдсэн байна.');
      await decided();
      return true;
    },
  };
}
