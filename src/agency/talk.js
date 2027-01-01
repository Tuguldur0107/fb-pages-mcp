// What the agents passed on to each other. Every line comes from a record that exists: a draft with its idea and
// review, the owner's decision, a lead or question the Messenger bot stored, a report, a study, or a message an
// agent sent with the agent_message tool. Nothing is made up for the scene.
import { AGENT_KEYS } from './office.js';

const DAY = 86_400_000;
export const TALK_DAYS = 7;

export function createTalkStore(pool) {
  return {
    async add({ from, to, text, draftId = null }) {
      await pool.query(`INSERT INTO agency_messages (from_agent, to_agent, text, draft_id) VALUES ($1,$2,$3,$4)`, [from, to, text, draftId]);
      await pool.query(`DELETE FROM agency_messages WHERE created_at < now() - interval '90 days'`);
    },
    async list({ days = TALK_DAYS, limit = 60 } = {}) {
      const { rows } = await pool.query(
        `SELECT id::int AS id, from_agent, to_agent, text, draft_id::int AS draft_id, created_at FROM agency_messages
          WHERE created_at > now() - make_interval(days => $1) ORDER BY id DESC LIMIT $2`,
        [days, limit],
      );
      return rows;
    },
  };
}

const cut = (s, n = 220) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x; };

/**
 * The exchanges of the last days, oldest first: { key, at, from, to, text, reply?, draft_id? }.
 * reply is what the other agent answered, also from the record (the critic's score and notes).
 */
export function exchanges({ drafts = [], leads = [], events = [], reports = [], suggestions = [], studies = [], messages = [], now = Date.now(), days = TALK_DAYS, limit = 40, stamp = (x) => new Date(x).toISOString().slice(0, 16).replace('T', ' ') }) {
  const from = now - days * DAY;
  const recent = (x) => x && new Date(x).getTime() > from && new Date(x).getTime() <= now;
  const out = [];
  const add = (at, a, b, text, more = {}) => { if (text && AGENT_KEYS.includes(a) && AGENT_KEYS.includes(b) && a !== b) out.push({ at: new Date(at).getTime(), from: a, to: b, text: cut(text), ...more }); };

  for (const d of drafts) {
    if (!recent(d.created_at)) continue;
    const at = new Date(d.created_at).getTime();
    if (d.idea) add(at - 2000, 'strategist', 'copywriter', d.idea, { draft_id: d.id });
    if (d.critic) add(at - 1000, d.video_url ? 'video' : 'composer', 'critic', `#${d.id} ${d.video_url ? 'reel' : 'постер'} шалгуулахаар өгсөн`, { draft_id: d.id, reply: cut(`${d.critic.score}/10. ${d.critic.notes || 'Тэнцсэн.'}`) });
  }
  // The owner's decisions reach the team through the manager. Approvals made in one go are one message.
  const decided = drafts.filter((d) => recent(d.decided_at) && ['published', 'rejected'].includes(d.status)).sort((a, b) => new Date(a.decided_at) - new Date(b.decided_at));
  let group = [];
  const flush = () => {
    if (!group.length) return;
    const last = group.at(-1);
    add(last.decided_at, 'manager', 'strategist', group.length === 1
      ? `#${last.id} батлагдлаа${last.schedule_at ? `, ${stamp(last.schedule_at)}-д гарна` : ''}`
      : `${group.length} пост батлагдлаа: ${group.map((d) => `#${d.id}`).join(', ')}`, { draft_id: last.id });
    group = [];
  };
  for (const d of decided) {
    if (d.status === 'rejected') { add(d.decided_at, 'manager', d.video_url ? 'video' : 'copywriter', `#${d.id} буцаагдлаа${d.note ? `: ${d.note}` : ''}`, { draft_id: d.id }); continue; }
    if (group.length && new Date(d.decided_at) - new Date(group.at(-1).decided_at) > 10 * 60_000) flush();
    group.push(d);
  }
  flush();

  for (const l of leads) if (recent(l.created_at)) add(l.created_at, 'support', 'sales', `Шинэ лид #${l.id} бүртгэлээ`);
  for (const e of events) if (e.kind === 'unknown' && e.question && recent(e.created_at)) add(e.created_at, 'support', 'kb', `Хариулж чадсангүй: «${cut(e.question, 160)}»`);
  for (const r of reports) {
    if (r.agent !== 'analyst' || !recent(r.created_at)) continue;
    const pages = r.data?.pages || [];
    add(r.created_at, 'analyst', 'strategist', `7 хоногийн тайлан: ${pages.reduce((s, p) => s + (p.posts || 0), 0)} пост, ${pages.reduce((s, p) => s + (p.reach || 0), 0)} үзэлт`);
  }
  const runs = new Map();
  for (const s of suggestions) {
    if (s.kind === 'improve' || !['sales', 'kb'].includes(s.agent) || !recent(s.created_at)) continue;
    const k = `${s.agent}|${new Date(s.created_at).toISOString().slice(0, 10)}`;
    const g = runs.get(k) || { agent: s.agent, at: s.created_at, n: 0 };
    g.n++; if (new Date(s.created_at) > new Date(g.at)) g.at = s.created_at;
    runs.set(k, g);
  }
  for (const g of runs.values()) add(g.at, g.agent, 'manager', g.agent === 'sales' ? `${g.n} лидийг дагах санал бэлдлээ` : `${g.n} мэдлэг нэмэх санал бэлдлээ`);
  for (const s of studies) if (s.status === 'done' && s.to_agent && recent(s.finished_at)) add(s.finished_at, s.agent, s.to_agent, s.finding);
  for (const m of messages) if (recent(m.created_at)) add(m.created_at, m.from_agent, m.to_agent, m.text, { draft_id: m.draft_id });

  return out.sort((a, b) => a.at - b.at).slice(-limit).map((x) => ({ ...x, key: `${x.from}-${x.to}-${x.at}-${x.draft_id || ''}` }));
}
