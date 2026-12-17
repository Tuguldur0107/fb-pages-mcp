// Fast loop for bot_reply jobs (separate from the 60 s publishing scheduler).
// Jobs for the same chat run in order; different chats run side by side.
export function startBotWorker({ pool, process: processEvent, intervalMs = 1000, notify }) {
  let busy = false;
  let again = false;
  let lastMaintenance = 0;

  async function claim(limit = 10) {
    const { rows } = await pool.query(
      `UPDATE jobs SET status='running', attempts=attempts+1, updated_at=now()
       WHERE id IN (SELECT id FROM jobs WHERE kind='bot_reply' AND status='pending' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id, payload`,
      [limit],
    );
    return rows.sort((a, b) => Number(a.id) - Number(b.id));
  }

  async function runJob(job) {
    try {
      const result = await processEvent(job.payload);
      await pool.query(`UPDATE jobs SET status='done', result=$2, updated_at=now() WHERE id=$1`, [job.id, result || {}]);
    } catch (e) {
      await pool.query(`UPDATE jobs SET status='failed', error=$2, updated_at=now() WHERE id=$1`, [job.id, e.message]);
      console.error(`[bot/worker] job ${job.id} failed: ${e.message}`);
      await notify?.send(`⚠️ Messenger ботын алдаа: ${e.message}`.slice(0, 500));
    }
  }

  async function tick() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        if (Date.now() - lastMaintenance > 3600_000) {
          lastMaintenance = Date.now();
          // A reply interrupted mid-way is not retried (it may already have reached the customer).
          await pool.query(`UPDATE jobs SET status='failed', error='Interrupted', updated_at=now() WHERE kind='bot_reply' AND status='running' AND updated_at < now() - interval '10 minutes'`);
          await pool.query(`DELETE FROM jobs WHERE kind='bot_reply' AND status IN ('done','failed') AND updated_at < now() - interval '14 days'`);
        }
        const jobs = await claim();
        const chats = new Map();
        for (const j of jobs) {
          const k = `${j.payload.page_id}:${j.payload.psid || j.payload.from_id}`;
          if (!chats.has(k)) chats.set(k, []);
          chats.get(k).push(j);
        }
        await Promise.all([...chats.values()].map(async (list) => { for (const j of list) await runJob(j); }));
        if (jobs.length) again = true;
      } while (again);
    } catch (e) {
      console.error('[bot/worker] tick error', e.message);
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return { kick: () => { void tick(); }, stop: () => clearInterval(timer) };
}
