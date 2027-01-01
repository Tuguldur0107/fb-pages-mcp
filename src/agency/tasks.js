// Work given to the agents: from the owner's chat, or by the Video Editor's own rhythm. One at a time, because
// drawing a reel uses the processor. A "note" is a wish for the weekly planning session, which reads it with the
// agency_insights tool and closes it with agency_task_done.
import { AGENTS } from './office.js';
import { localParts } from './ops.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const TASK_KINDS = ['reel', 'poster', 'report', 'note'];
export const REPORTERS = ['manager', 'sales', 'analyst', 'kb'];
const STUCK_MIN = 20; // a task "working" for longer was cut off by a restart

// The Video Editor makes a reel on its own when none was made for this long, and not while reels pile up undecided.
export const REEL = { everyMs: 3 * DAY, retryMs: DAY, hours: [9, 21], maxWaiting: 2, brands: ['chipmo', 'entry'] };

export function createTaskStore(pool) {
  const cols = `id::int AS id, agent, kind, brand, text, schedule_at, asked_in, status, result, draft_id::int AS draft_id, created_at, started_at, finished_at`;
  return {
    async add({ agent, kind, brand = null, text, scheduleAt = null, askedIn = null }) {
      return (await pool.query(`INSERT INTO agency_tasks (agent, kind, brand, text, schedule_at, asked_in) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${cols}`, [agent, kind, brand, text, scheduleAt, askedIn])).rows[0];
    },
    /** open: only the ones not finished yet. */
    async list({ open = false, kind = null, days = 30, limit = 100 } = {}) {
      return (await pool.query(
        `SELECT ${cols} FROM agency_tasks WHERE ($1::text IS NULL OR kind=$1) AND CASE WHEN $2 THEN status IN ('open','working') ELSE created_at > now() - make_interval(days => $3) END ORDER BY id DESC LIMIT $4`,
        [kind, open, days, limit],
      )).rows;
    },
    /** The oldest waiting task, now being worked on. Two servers never take the same one. */
    async claim() {
      return (await pool.query(
        `UPDATE agency_tasks SET status='working', started_at=now() WHERE id = (SELECT id FROM agency_tasks WHERE status='open' AND kind <> 'note' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING ${cols}`,
      )).rows[0] || null;
    },
    async finish(id, { status, result = null, draftId = null }) {
      return (await pool.query(`UPDATE agency_tasks SET status=$2, result=$3, draft_id=$4, finished_at=now() WHERE id=$1 AND status IN ('open','working')`, [id, status, result, draftId])).rowCount === 1;
    },
    async cancel(id) { return (await pool.query(`UPDATE agency_tasks SET status='cancelled', finished_at=now() WHERE id=$1 AND status='open'`, [id])).rowCount === 1; },
    async stuck() {
      return (await pool.query(`UPDATE agency_tasks SET status='failed', result='Сервер дахин ассан тул тасарсан', finished_at=now() WHERE status='working' AND started_at < now() - make_interval(mins => ${STUCK_MIN}) RETURNING ${cols}`)).rows;
    },
  };
}

/** The brand the Video Editor's next own reel is for, or null when it is not time. */
export function nextReel({ tasks, drafts, now = new Date(), tz = 480, rules = REEL }) {
  const { hour } = localParts(now, tz);
  if (hour < rules.hours[0] || hour >= rules.hours[1]) return null;
  const reels = drafts.filter((d) => d.video_url);
  const mine = tasks.filter((x) => x.kind === 'reel');
  if (mine.some((x) => ['open', 'working'].includes(x.status))) return null;
  if (mine.some((x) => x.status === 'failed' && now - new Date(x.finished_at || x.created_at) < rules.retryMs)) return null;
  if (reels.filter((d) => d.status === 'pending').length >= rules.maxWaiting) return null;
  const last = (brand) => Math.max(0, ...reels.filter((d) => !brand || d.brand === brand).map((d) => new Date(d.created_at).getTime()));
  if (now - last() < rules.everyMs) return null;
  return [...rules.brands].sort((a, b) => last(a) - last(b))[0];
}

/** deps: { tasks, chats, make(kind, v), report: { [agent](): Promise }, drafts, tzOffsetMinutes, canSpend?(), now? } */
export function createWorker(deps) {
  const name = new Map(AGENTS.map((a) => [a.key, a.name]));
  const tell = (x, text, draftId = null) => deps.chats.add({ agent: x.asked_in || x.agent, role: 'agent', text, draftId }).catch((e) => console.error('[agency/tasks] chat:', e.message));
  const who = (x) => (x.asked_in && x.asked_in !== x.agent ? `${name.get(x.agent)}: ` : '');

  async function work(x) {
    try {
      if (x.kind === 'report') {
        await deps.report[x.agent]();
        await deps.tasks.finish(x.id, { status: 'done', result: 'Тайлан гарсан' });
        await tell(x, `${who(x)}Тайлангаа гаргалаа. «Ажил» хэсэг болон Telegram дээр байна.`);
        return;
      }
      const d = await deps.make(x.kind, { brand: x.brand, text: x.text, scheduleAt: x.schedule_at ? new Date(x.schedule_at) : null });
      await deps.tasks.finish(x.id, { status: 'done', result: `#${d.id}`, draftId: d.id });
      await tell(x, `${who(x)}${x.kind === 'reel' ? 'Reel' : 'Постер'} #${d.id} бэлэн, Critic ${d.critic?.score ?? '?'}/10 өгсөн.${d.label ? ` ${d.label}-д гаргахаар санал болгосон.` : ''} Таны зөвшөөрлийг хүлээж байна.`, d.id);
    } catch (e) {
      console.error(`[agency/tasks] #${x.id} ${x.kind}: ${e.message}`);
      await deps.tasks.finish(x.id, { status: 'failed', result: e.message.slice(0, 300) });
      await tell(x, `${who(x)}${x.kind === 'reel' ? 'Reel' : x.kind === 'poster' ? 'Постер' : 'Тайлан'} болсонгүй. Шалтгаан: ${e.message.slice(0, 250)}`);
    }
  }

  let running = null;
  /** Does everything that waits. Returns at once when it is already working. */
  function kick() {
    running ??= (async () => {
      let n = 0;
      try { for (let x = await deps.tasks.claim(); x; x = await deps.tasks.claim()) { await work(x); n += 1; } } catch (e) { console.error('[agency/tasks]', e.message); } finally { running = null; }
      return n;
    })();
    return running;
  }

  return {
    kick,
    /** Called every few minutes: what was cut off, what waits, and the Video Editor's own next reel. */
    async tick() {
      for (const x of await deps.tasks.stuck()) await tell(x, `${who(x)}Сервер дахин ассан тул ажил маань тасарлаа. Хэлбэл дахин эхэлье.`);
      const now = deps.now ? deps.now() : new Date();
      const brand = nextReel({ tasks: await deps.tasks.list({ kind: 'reel' }), drafts: await deps.drafts.list({ limit: 200 }), now, tz: deps.tzOffsetMinutes ?? 480 });
      if (brand && (!deps.canSpend || await deps.canSpend())) {
        // A wish the owner left for the Video Editor comes first.
        const wish = (await deps.tasks.list({ open: true, kind: 'note' })).filter((x) => x.agent === 'video' && (!x.brand || x.brand === brand)).at(-1);
        await deps.tasks.add({ agent: 'video', kind: 'reel', brand, text: wish?.text || '' });
        if (wish) await deps.tasks.finish(wish.id, { status: 'done', result: 'Reel-ийн сэдэв болгосон' });
      }
      return kick();
    },
  };
}
