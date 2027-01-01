// The agency's operations team: Борлуулалт (sales), Анализч (analyst), Мэдлэгийн сангийн хянагч (kb) and the
// Менежер's morning report. They run on the server on a schedule and only PROPOSE: follow-up drafts, knowledge
// edits and insights land in agency_suggestions / agency_reports and in Telegram for a person to act on.
// Nothing here messages a customer, publishes a post or changes the knowledge base.

const DAY = 86_400_000;
const HOUR = 3_600_000;

// When a lead should be chased again, by pipeline status.
export const FOLLOW_UP_AFTER = { new: 1 * DAY, contacted: 3 * DAY, quoted: 5 * DAY };
const STATUS_MN = { new: 'шинэ', contacted: 'холбогдсон', quoted: 'үнийн санал өгсөн', won: 'амжилттай', lost: 'болоогүй' };
const HOT_WORDS = /(үнэ|үнийн санал|санал|демо|demo|гэрээ|худалдаж|авмаар|захиал|хэд вэ|төлбөр|quote|price|invoice|нэхэмжл)/i;

/** 0-100 score with the reasons, from what the lead record and chat show. Rules only, no AI. */
export function scoreLead(lead, { now = new Date(), lastUserAt = null } = {}) {
  let score = 0;
  const reasons = [];
  if (lead.phone) { score += 30; reasons.push('утас өгсөн'); }
  if (lead.company) { score += 15; reasons.push('байгууллагатай'); }
  if (lead.need && HOT_WORDS.test(lead.need)) { score += 25; reasons.push('үнэ, демо, захиалга асуусан'); }
  else if (lead.need) { score += 10; reasons.push('хэрэгцээгээ бичсэн'); }
  if (lead.status === 'quoted') { score += 15; reasons.push('үнийн санал авсан'); }
  if (lead.status === 'contacted') { score += 5; }
  const last = lastUserAt ? new Date(lastUserAt) : new Date(lead.created_at);
  const age = now - last;
  if (age < DAY) { score += 15; reasons.push('24 цагт бичсэн'); }
  else if (age > 14 * DAY) { score -= 20; reasons.push('2 долоо хоног чимээгүй'); }
  if (lead.status === 'won' || lead.status === 'lost') score = 0;
  return { score: Math.max(0, Math.min(100, score)), reasons };
}

/** True while Messenger still lets the page write first-party (24 hours after the customer's last message). */
export function inMessagingWindow(lastUserAt, now = new Date()) {
  return !!lastUserAt && now - new Date(lastUserAt) < 24 * HOUR;
}

/** Leads that are due a follow-up, oldest touch first. lastTouch(lead) = last update or creation. */
export function followUpsDue(leads, now = new Date()) {
  const out = [];
  for (const l of leads) {
    const wait = FOLLOW_UP_AFTER[l.status || 'new'];
    if (!wait) continue;
    const touched = new Date(l.updated_at || l.created_at);
    if (now - touched >= wait) out.push({ lead: l, days: Math.floor((now - touched) / DAY) });
  }
  return out.sort((a, b) => b.days - a.days);
}

const who = (l) => [l.name, l.company].filter(Boolean).join(', ') || `Лид #${l.id}`;

/** Plain-text pipeline for Telegram. */
export function pipelineText({ leads, scored, due, drafts }) {
  const by = {};
  for (const l of leads) by[l.status || 'new'] = (by[l.status || 'new'] || 0) + 1;
  const counts = Object.entries(STATUS_MN).filter(([k]) => by[k]).map(([k, t]) => `${t} ${by[k]}`).join(', ') || 'лид алга';
  const top = scored.filter((x) => x.score > 0).slice(0, 5).map((x) => `• ${who(x.lead)}: ${x.score} оноо (${x.reasons.join(', ')})`);
  const lines = [`💼 Sales: ${counts}`];
  if (top.length) lines.push('', 'Хамгийн халуун:', ...top);
  if (due.length) lines.push('', `Дагах ${due.length} лид:`, ...due.slice(0, 8).map((d) => `• ${who(d.lead)}: ${STATUS_MN[d.lead.status || 'new']}, ${d.days} хоног`));
  if (drafts) lines.push('', `${drafts} дагах зурвасын ноорог /admin/office/sales дээр хүлээж байна. Илгээхээс өмнө хүн уншина.`);
  return lines.join('\n');
}

/** Post results over a period. Posts before countFrom (e.g. the day the Meta app went Live) are left out. */
export function analyzePosts(posts, { countFrom = null } = {}) {
  const from = countFrom ? new Date(countFrom) : null;
  const counted = [];
  const skipped = [];
  for (const p of posts) (from && new Date(p.created_time) < from ? skipped : counted).push(p);
  const eng = (p) => (p.reactions || 0) + (p.comments || 0) * 2 + (p.shares || 0) * 3 + (p.clicks || 0);
  const withScore = counted.map((p) => ({ ...p, engagement: eng(p) })).sort((a, b) => b.engagement - a.engagement);
  const total = (k) => counted.reduce((s, p) => s + (p[k] || 0), 0);
  return {
    posts: counted.length,
    skipped: skipped.length,
    reach: total('views'),
    reactions: total('reactions'),
    comments: total('comments'),
    shares: total('shares'),
    best: withScore.slice(0, 3).map((p) => ({ id: p.id, text: (p.message || '').slice(0, 80), engagement: p.engagement, views: p.views ?? null, type: p.type })),
    worst: withScore.length > 3 ? withScore.slice(-2).map((p) => ({ id: p.id, text: (p.message || '').slice(0, 80), engagement: p.engagement })) : [],
  };
}

const norm = (q) => String(q || '').toLowerCase().replace(/[?!.,"«»]/g, ' ').replace(/\s+/g, ' ').trim();

/** The name a knowledge proposal is filed under: one per brand and wording of the question. */
export const questionRef = (brand, question) => `q:${brand || ''}:${norm(question).slice(0, 60)}`;

/** Unanswered questions grouped by their wording, most asked first. */
export function groupQuestions(events) {
  const groups = new Map();
  for (const e of events) {
    const text = e.question || e.detail;
    if (!text) continue;
    const key = `${e.brand || ''}|${norm(text).slice(0, 60)}`;
    const g = groups.get(key) || { brand: e.brand || null, question: text, count: 0, kinds: new Set(), ids: [] };
    g.count++; g.kinds.add(e.kind); g.ids.push(e.id);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, kinds: [...g.kinds] })).sort((a, b) => b.count - a.count);
}

/** Menежер's morning summary for Telegram. */
export function morningText({ date, pending, scheduledToday, newLeads, due, unknown, suggestions, idleAgents }) {
  const lines = [`☀️ Өглөөний тайлан, ${date}`];
  lines.push(pending ? `• ${pending} пост таны зөвшөөрлийг хүлээж байна: /admin/approvals` : '• Зөвшөөрөл хүлээж буй пост алга');
  if (scheduledToday.length) lines.push(`• Өнөөдөр ${scheduledToday.length} пост гарна: ${scheduledToday.map((s) => `${s.time} ${s.text}`).join('; ')}`);
  else lines.push('• Өнөөдөр товлосон пост алга');
  lines.push(`• Өчигдөр ${newLeads} шинэ лид, ${due} лид дагах ээлжтэй`);
  if (unknown) lines.push(`• Бот ${unknown} асуултад хариулж чадаагүй: /admin/questions`);
  if (suggestions) lines.push(`• Агентуудын ${suggestions} санал шийдвэр хүлээж байна: /admin/office`);
  if (idleAgents.length) lines.push(`• 7 хоног ажиллаагүй агент: ${idleAgents.join(', ')}`);
  return lines.join('\n');
}

// ---------- Local time and schedule ----------
export function localParts(now, tzOffsetMinutes) {
  const d = new Date(now.getTime() + tzOffsetMinutes * 60_000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), weekday: d.getUTCDay() /* 0 = Sunday */ };
}

// [agent, run at this local hour or later, weekly on this weekday (null = daily)]
export const OPS_SCHEDULE = [
  ['manager', 9, null],
  ['sales', 9, null],
  ['analyst', 9, 1],
  ['kb', 9, 1],
];

/** Which agents are due now, given the last run date per agent (local YYYY-MM-DD). Runs at most once a day. */
export function dueAgents(now, lastRuns, tzOffsetMinutes = 480) {
  const { date, hour, weekday } = localParts(now, tzOffsetMinutes);
  return OPS_SCHEDULE.filter(([agent, h, wd]) => hour >= h && (wd === null || wd === weekday) && lastRuns[agent] !== date).map(([a]) => a);
}

// ---------- Storage ----------
export function createOpsStore(pool) {
  const cols = `id::int AS id, agent, kind, ref, title, body, status, decided_by, decided_at, created_at`;
  return {
    async addSuggestion({ agent, kind, ref = null, title, body }) {
      // One open suggestion per thing: a new run refreshes the text instead of piling up copies.
      const { rows } = await pool.query(
        `UPDATE agency_suggestions SET title=$4, body=$5, created_at=now() WHERE agent=$1 AND kind=$2 AND ref IS NOT DISTINCT FROM $3 AND status='pending' RETURNING ${cols}`,
        [agent, kind, ref, title, body],
      );
      if (rows[0]) return rows[0];
      return (await pool.query(`INSERT INTO agency_suggestions (agent, kind, ref, title, body) VALUES ($1,$2,$3,$4,$5) RETURNING ${cols}`, [agent, kind, ref, title, body])).rows[0];
    },
    async listSuggestions({ agent = null, status = 'pending', limit = 50 } = {}) {
      const { rows } = await pool.query(
        `SELECT ${cols} FROM agency_suggestions WHERE ($1::text IS NULL OR agent=$1) AND ($2::text IS NULL OR status=$2) ORDER BY id DESC LIMIT $3`,
        [agent, status, limit],
      );
      return rows;
    },
    async countSuggestions() {
      return (await pool.query(`SELECT count(*)::int AS n FROM agency_suggestions WHERE status='pending'`)).rows[0].n;
    },
    async decide(id, { status, by }) {
      return (await pool.query(`UPDATE agency_suggestions SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1 AND status='pending'`, [id, status, by])).rowCount === 1;
    },
    /** Stops following an improvement that was accepted earlier. */
    async withdraw(id, { by }) {
      return (await pool.query(`UPDATE agency_suggestions SET status='dismissed', decided_by=$2, decided_at=now() WHERE id=$1 AND status='done' AND kind='improve'`, [id, by])).rowCount === 1;
    },
    async addReport({ agent, periodStart, periodEnd, data, text }) {
      return (await pool.query(
        `INSERT INTO agency_reports (agent, period_start, period_end, data, text) VALUES ($1,$2,$3,$4,$5) RETURNING id::int AS id`,
        [agent, periodStart, periodEnd, JSON.stringify(data), text],
      )).rows[0];
    },
    async latestReports({ agent = null, limit = 5 } = {}) {
      const { rows } = await pool.query(
        `SELECT id::int AS id, agent, period_start, period_end, data, text, created_at FROM agency_reports WHERE ($1::text IS NULL OR agent=$1) ORDER BY id DESC LIMIT $2`,
        [agent, limit],
      );
      return rows;
    },
  };
}

// ---------- Improvements the agents proposed (src/agency/study.js) ----------
export const isImprove = (s) => s.kind === 'improve';
/** Changes the owner accepted for one agent, as lines for its instructions. */
export async function rulesOf(ops, agent) {
  const rows = ops?.listSuggestions ? await ops.listSuggestions({ agent, status: 'done', limit: 50 }).catch(() => []) : [];
  return rows.filter(isImprove).slice(0, 5).map((s) => s.title);
}

// ---------- The agents ----------
/**
 * deps: { store (bot store), ops (createOpsStore), office, drafts, notify, llm?: { text(system, user, maxTokens) },
 *         pages: () => [{id,name,brand}], posts: (pageId) => posts with insights, scheduled: (pageId) => Meta scheduled posts,
 *         kb: (brand) => knowledge text, tzOffsetMinutes, countFrom, now? }
 */
export function createOpsAgents(deps) {
  const now = () => (deps.now ? deps.now() : new Date());
  const tz = deps.tzOffsetMinutes ?? 480;
  const status = (agent, s, task) => deps.office.setStatus(agent, { status: s, task }).catch(() => {});
  // An improvement the owner accepted is part of that agent's instructions from then on.
  const ask = async (agent, system, user, max = 500) => {
    if (!deps.llm) return null;
    const own = await rulesOf(deps.ops, agent);
    return deps.llm.text(own.length ? `${system}\n\nЭзэмшигчийн зөвшөөрсөн сайжруулалт, үүнийг мөрд:\n${own.map((x) => `- ${x}`).join('\n')}` : system, user, max, { purpose: agent }).catch((e) => { console.error(`[agency/ops] AI: ${e.message}`); return null; });
  };

  async function sales() {
    await status('sales', 'working', 'Лидүүдийг дүгнэж, дагах жагсаалт гаргаж байна');
    const leads = await deps.store.listLeads({ limit: 500 });
    const open = leads.filter((l) => !['won', 'lost'].includes(l.status));
    const lastAt = new Map();
    for (const l of open) if (l.conversation_id) lastAt.set(l.id, await deps.store.lastUserMessageAt(l.conversation_id).catch(() => null));
    const scored = open.map((l) => ({ lead: l, ...scoreLead(l, { now: now(), lastUserAt: lastAt.get(l.id) }) })).sort((a, b) => b.score - a.score);
    const due = followUpsDue(open, now());
    let drafts = 0;
    for (const d of due.slice(0, 10)) {
      const l = d.lead;
      const inWindow = inMessagingWindow(lastAt.get(l.id), now());
      const text = inWindow ? await ask('sales',
        'Чи Монгол B2B компанийн борлуулалтын менежерийн туслах. Харилцагчид Messenger-ээр илгээх богино, эелдэг дагах зурвасын НООРОГ бич: 2-3 өгүүлбэр, монголоор, үнэ болон хөнгөлөлт зохиохгүй, нэг тодорхой асуултаар төгсгө. Зөвхөн зурвасын текстийг бич.',
        `Харилцагч: ${who(l)}\nХэрэгцээ: ${l.need || '-'}\nЯвц: ${STATUS_MN[l.status || 'new']}, ${d.days} хоног хариугүй`,
        300,
      ) : null;
      const body = text
        ? `Ноорог (Messenger-ийн 24 цаг нээлттэй):\n${text.trim()}`
        : `Messenger-ийн 24 цаг хаагдсан тул бот бичиж чадахгүй. ${l.phone ? `Утсаар залгах: ${l.phone}` : 'Утасгүй тул хариуг нь хүлээнэ.'}`;
      await deps.ops.addSuggestion({ agent: 'sales', kind: 'follow_up', ref: `lead:${l.id}`, title: `${who(l)}: ${STATUS_MN[l.status || 'new']}, ${d.days} хоног`, body });
      drafts++;
    }
    await deps.notify.send(pipelineText({ leads, scored, due, drafts }));
    await status('sales', 'done', `${open.length} нээлттэй лид дүгнэсэн, ${due.length} дагах ээлжтэй`);
    return { open: open.length, due: due.length, suggestions: drafts, top: scored.slice(0, 5).map((x) => ({ id: x.lead.id, who: who(x.lead), score: x.score, reasons: x.reasons })) };
  }

  async function analyst() {
    await status('analyst', 'working', 'Долоо хоногийн постын үр дүнг шинжилж байна');
    const end = now();
    const start = new Date(end - 7 * DAY);
    const from = deps.countFrom && new Date(deps.countFrom) > start ? new Date(deps.countFrom) : start;
    const out = [];
    for (const p of await deps.pages()) {
      const posts = (await deps.posts(p.id).catch(() => [])).filter((x) => new Date(x.created_time) >= start);
      out.push({ page: p.name, brand: p.brand, ...analyzePosts(posts, { countFrom: from }) });
    }
    const facts = out.map((r) => `${r.page}: ${r.posts} пост (тооцоогүй ${r.skipped}), үзэлт ${r.reach}, реакц ${r.reactions}, коммент ${r.comments}, хуваалцсан ${r.shares}. Шилдэг: ${r.best.map((b) => `"${b.text}" (${b.engagement})`).join('; ') || '-'}`).join('\n');
    const insight = await ask('analyst',
      'Чи Facebook пэйжийн анализч. Өгөгдсөн тооноос дараагийн долоо хоногийн контентод хэрэгтэй 3 дүгнэлт гарга (юу ажилласан, юу ажиллаагүй, юуг дахин турших). Тоо бага бол "өгөгдөл хангалтгүй" гэж шударгаар хэл. Монголоор, богино жагсаалтаар.',
      facts, 400,
    );
    const text = [`📊 Analyst: ${start.toISOString().slice(0, 10)}–${end.toISOString().slice(0, 10)}`, facts, insight ? `\n${insight.trim()}` : '', from > start ? `\n${from.toISOString().slice(0, 10)}-ээс өмнөх постыг тооцоогүй (апп Live болохоос өмнө олон нийтэд харагдахгүй байсан).` : ''].filter(Boolean).join('\n');
    await deps.ops.addReport({ agent: 'analyst', periodStart: start, periodEnd: end, data: { pages: out, countFrom: from }, text });
    await deps.notify.send(text);
    await status('analyst', 'done', `Долоо хоногийн тайлан: ${out.reduce((s, r) => s + r.posts, 0)} пост шинжилсэн`);
    await deps.boostIdea?.(); // at most a proposal on the owner's desk
    return { pages: out, insight };
  }

  async function kb() {
    await status('kb', 'working', 'Ботын хариулж чадаагүй асуултуудыг хянаж байна');
    const events = await deps.store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 200 });
    const groups = groupQuestions(events).slice(0, 8);
    let made = 0;
    for (const g of groups) {
      const knowledge = g.brand ? await deps.kb(g.brand).catch(() => '') : '';
      const proposal = await ask('kb',
        'Чи чатботын мэдлэгийн сангийн редактор. Харилцагчийн асуултад хариулахад мэдлэгийн санд юу дутуу байгааг тодорхойлж, нэмэх богино хэсгийн НООРОГ бич. Мэдэхгүй баримтыг (үнэ, хугацаа, утас) зохиохгүй: оронд нь [ЛИЛ БӨГЛӨНӨ] гэж үлдээ. Хэрэв мэдлэгт хариулт аль хэдийн байгаа бол "Мэдлэгт байгаа:" гэж эхлээд аль хэсэг болохыг хэл.',
        `Асуулт (${g.count} удаа): ${g.question}\n\nОдоогийн мэдлэг:\n${knowledge.slice(0, 24000)}`,
        500,
      );
      const body = proposal ? proposal.trim() : 'AI холбогдоогүй тул ноорог гараагүй. Хариултыг мэдлэгийн санд нэмэх эсэхээ шийднэ үү.';
      await deps.ops.addSuggestion({ agent: 'kb', kind: 'kb_edit', ref: questionRef(g.brand, g.question), title: `${g.brand ? `${g.brand}: ` : ''}${g.question.slice(0, 120)} (${g.count} удаа)`, body });
      made++;
    }
    if (made) await deps.notify.send(`📚 Librarian: ботын хариулж чадаагүй ${events.length} асуултаас ${made} нэмэлтийн санал гаргасан. /admin/office/kb дээр шалгана уу. Мэдлэгийг хүн батлахаас өмнө өөрчлөхгүй.`);
    await status('kb', 'done', made ? `${made} мэдлэгийн нэмэлт санал болгосон` : 'Шинэ хариулаагүй асуулт алга');
    return { events: events.length, suggestions: made, top: groups.map((g) => ({ question: g.question, count: g.count, brand: g.brand })) };
  }

  async function manager() {
    await status('manager', 'working', 'Өглөөний тайлан бэлдэж байна');
    const t = now();
    const { date } = localParts(t, tz);
    const pending = await deps.drafts.countPending().catch(() => 0);
    const scheduledToday = [];
    for (const p of await deps.pages()) {
      for (const s of await deps.scheduled(p.id).catch(() => [])) {
        const at = new Date(Number(s.scheduled_publish_time) * 1000);
        if (localParts(at, tz).date === date) scheduledToday.push({ time: new Date(at.getTime() + tz * 60_000).toISOString().slice(11, 16), text: `${p.name}: ${(s.message || '').slice(0, 40)}` });
      }
    }
    scheduledToday.sort((a, b) => a.time.localeCompare(b.time));
    const leads = await deps.store.listLeads({ limit: 500 });
    const newLeads = leads.filter((l) => t - new Date(l.created_at) < DAY).length;
    const due = followUpsDue(leads.filter((l) => !['won', 'lost'].includes(l.status)), t).length;
    const unknown = (await deps.store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 200 })).length;
    const suggestions = await deps.ops.countSuggestions();
    const desks = await deps.office.list().catch(() => []);
    const idleAgents = (deps.watchAgents || []).filter(([key]) => {
      const d = desks.find((x) => x.agent === key);
      return !d || t - new Date(d.updated_at) > 7 * DAY;
    }).map(([, name]) => name);
    const text = morningText({ date, pending, scheduledToday, newLeads, due, unknown, suggestions, idleAgents });
    await deps.notify.send(text);
    await status('manager', pending ? 'waiting' : 'done', pending ? `Өглөөний тайлан илгээсэн; ${pending} пост зөвшөөрөл хүлээж байна` : 'Өглөөний тайлан илгээсэн');
    return { date, pending, scheduledToday, newLeads, due, unknown, suggestions, idleAgents, text };
  }

  const run = { sales, analyst, kb, manager };

  return {
    run,
    /** Runs whichever agents are due. Safe to call often: each runs at most once per local day. */
    async tick() {
      const last = (await deps.store.getSetting('agency_ops_last_run')) || {};
      const due = dueAgents(now(), last, tz);
      for (const agent of due) {
        last[agent] = localParts(now(), tz).date;
        await deps.store.setSetting('agency_ops_last_run', last); // mark first so a crash does not repeat Telegram messages
        try { await run[agent](); } catch (e) {
          console.error(`[agency/ops] ${agent} failed: ${e.message}`);
          await status(agent, 'idle', `Алдаа: ${e.message.slice(0, 150)}`);
        }
      }
      return due;
    },
  };
}
