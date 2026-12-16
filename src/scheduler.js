// Job queue worker for things Meta cannot schedule natively (Stories),
// and for posts/reels the user wants queued locally.
import { pool } from './db.js';
import { publishStory, publishPost, publishReel } from './publish.js';
import { cleanupOldMedia } from './media.js';
import { config } from './config.js';

const runners = {
  story: (pageId, p) => publishStory(pageId, p),
  post: (pageId, p) => publishPost(pageId, p),
  reel: (pageId, p) => publishReel(pageId, p),
};

async function claimDueJobs(limit = 5) {
  const { rows } = await pool.query(
    `UPDATE jobs SET status='running', attempts=attempts+1, updated_at=now()
     WHERE id IN (
       SELECT id FROM jobs WHERE status='pending' AND run_at <= now() AND kind <> 'bot_reply'
       ORDER BY run_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, kind, page_id, payload`,
    [limit],
  );
  return rows;
}

async function tick() {
  // A job left "running" by a crash is not retried automatically: it may already be live on Facebook.
  await pool.query(
    `UPDATE jobs SET status='failed', error='Interrupted while publishing; check the Page before retrying', updated_at=now()
     WHERE status='running' AND kind <> 'bot_reply' AND updated_at < now() - interval '15 minutes'`,
  );
  for (const job of await claimDueJobs()) {
    try {
      const result = await runners[job.kind](job.page_id, job.payload);
      await pool.query(`UPDATE jobs SET status='done', result=$2, updated_at=now() WHERE id=$1`, [job.id, result]);
      console.log(`[scheduler] job ${job.id} (${job.kind}) done`);
    } catch (e) {
      await pool.query(`UPDATE jobs SET status='failed', error=$2, updated_at=now() WHERE id=$1`, [job.id, e.message]);
      console.error(`[scheduler] job ${job.id} failed: ${e.message}`);
    }
  }
}

export function startScheduler() {
  let busy = false;
  let lastCleanup = 0;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await tick();
      if (Date.now() - lastCleanup > 6 * 3600_000) { lastCleanup = Date.now(); await cleanupOldMedia(); }
    } catch (e) {
      console.error('[scheduler] tick error', e.message);
    } finally {
      busy = false;
    }
  }, config.schedulerIntervalMs);
}

export async function listJobs({ status, limit = 50 }) {
  const { rows } = await pool.query(
    `SELECT j.id::int AS id, j.kind, j.page_id, p.name AS page_name, j.run_at, j.status, j.error, j.result, j.payload
     FROM jobs j JOIN pages p ON p.id=j.page_id
     WHERE j.kind <> 'bot_reply' AND ($1::text IS NULL OR j.status=$1) ORDER BY j.run_at DESC LIMIT $2`,
    [status || null, limit],
  );
  return rows;
}

export async function cancelJob(id) {
  const { rowCount } = await pool.query(
    `UPDATE jobs SET status='cancelled', updated_at=now() WHERE id=$1 AND status='pending'`, [id],
  );
  if (!rowCount) throw new Error(`Job ${id} is not pending (already running, done, failed or cancelled).`);
  return { cancelled: id };
}
