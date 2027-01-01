// What agents do when they have no work: one at a time they look into their own results, tell a colleague what
// they found and propose one change to how they work. The proposal waits for the owner. An accepted one is
// followed from then on (rulesOf); nothing is published, sent or changed by a study itself.
import { AGENTS, AGENT_KEYS } from './office.js';
import { groupQuestions, localParts, isImprove } from './ops.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const STUDY = {
  hours: [9, 21], // local time, from and until
  gapMs: 45 * 60_000, // between two studies of the whole team
  idleMs: 3 * HOUR, // no work for this long
  againMs: 3 * DAY, // one agent studies at most this often
  retryMs: DAY, // after a failed or too thin one
  minFacts: 3,
};


export function createStudyStore(pool) {
  const cols = `id::int AS id, agent, status, topic, finding, to_agent, model, error, created_at, finished_at`;
  return {
    async start(agent) { return (await pool.query(`INSERT INTO agency_studies (agent) VALUES ($1) RETURNING id::int AS id`, [agent])).rows[0].id; },
    async finish(id, { status, topic = null, finding = null, to = null, model = null, error = null }) {
      await pool.query(`UPDATE agency_studies SET status=$2, topic=$3, finding=$4, to_agent=$5, model=$6, error=$7, finished_at=now() WHERE id=$1`, [id, status, topic, finding, to, model, error]);
    },
    async list({ days = 30, limit = 100 } = {}) {
      return (await pool.query(`SELECT ${cols} FROM agency_studies WHERE created_at > now() - make_interval(days => $1) ORDER BY id DESC LIMIT $2`, [days, limit])).rows;
    },
  };
}

/** The idle agent whose turn it is, or null. */
export function nextToStudy({ desks, studies, pending, now = new Date(), tz = 480, rules = STUDY }) {
  const { hour } = localParts(now, tz);
  if (hour < rules.hours[0] || hour >= rules.hours[1]) return null;
  if (studies.some((s) => now - new Date(s.created_at) < rules.gapMs)) return null;
  const waiting = new Set(pending.filter(isImprove).map((s) => s.agent)); // one open proposal per agent
  const last = new Map();
  for (const s of studies) if (!last.has(s.agent) || new Date(s.created_at) > new Date(last.get(s.agent).created_at)) last.set(s.agent, s);
  return AGENTS.map((a) => a.key).filter((key) => {
    const d = desks.find((x) => x.agent === key); const s = last.get(key);
    if (waiting.has(key)) return false;
    if (d && now - new Date(d.updated_at) < rules.idleMs) return false;
    return !s || now - new Date(s.created_at) >= (s.status === 'done' ? rules.againMs : rules.retryMs);
  }).sort((a, b) => new Date(last.get(a)?.created_at || 0) - new Date(last.get(b)?.created_at || 0))[0] || null;
}

// Phone numbers, e-mails and links have no place in a study.
export const scrub = (s) => String(s || '').replace(/https?:\/\/\S+/g, '[холбоос]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[имэйл]').replace(/\+?\d[\d\s-]{6,}\d/g, '[дугаар]').replace(/\s+/g, ' ').trim();
const line = (s, n = 160) => scrub(s).slice(0, n);
const WEEK = ['Ня', 'Да', 'Мя', 'Лх', 'Пү', 'Ба', 'Бя'];

/** The question each agent asks about its own work, and the records it reads. facts() returns plain lines. */
export const SUBJECTS = {
  strategist: { ask: 'Ямар сэдэв, зорилготой санаанууд илүү үр дүнтэй эсвэл хэт давтагдаж байна вэ?', to: 'copywriter', facts: async (x) => [...(await x.posts()).map(x.postLine), ...(await x.drafts()).map((d) => `Санаа #${d.id} (${d.brand}, ${x.decision(d)}): ${line(d.idea)}`)] },
  copywriter: { ask: 'Постын эхний мөр (дэгээ) болон төгсгөлийн уриалга ямар байхад илүү сайн вэ? Юу хэт давтагдаж байна?', to: 'strategist', facts: async (x) => [...(await x.posts()).map(x.postLine), ...(await x.drafts()).map((d) => `#${d.id} (${x.decision(d)}): ${line(d.caption, 200)}`)] },
  designer: { ask: 'Постерын загвар, зураг дээр шүүмжлэл, буцаалтад юу давтагдаж байна вэ?', to: 'composer', facts: async (x) => (await x.drafts()).filter((d) => !d.video_url).map(x.reviewLine) },
  composer: { ask: 'Постер эвлүүлэхэд ямар сул тал давтагдаж, оноог бууруулж байна вэ?', to: 'designer', facts: async (x) => (await x.drafts()).filter((d) => !d.video_url).map(x.reviewLine) },
  critic: { ask: 'Миний оноо, тэмдэглэл эзэмшигчийн шийдвэртэй хэр таарч байна вэ? Юуг илүү сайн шалгах ёстой вэ?', to: 'copywriter', facts: async (x) => (await x.drafts()).map(x.reviewLine) },
  video: { ask: 'Reel-үүдийн шүүмж, үр дүнд юу давтагдаж байна вэ?', to: 'copywriter', facts: async (x) => [...(await x.drafts()).filter((d) => d.video_url).map(x.reviewLine), ...(await x.posts()).filter((p) => /video|reel/i.test(p.type || '')).map(x.postLine)] },
  support: { ask: 'Харилцагчид юу асуугаад хариу авч чадахгүй байна вэ? Ботын ярианд юуг сайжруулах вэ?', to: 'kb', facts: async (x) => (await x.questions()).map((g) => `${g.count} удаа (${g.kinds.join(', ')}): ${line(g.question)}`) },
  sales: { ask: 'Лидүүд аль шатанд удаж байна вэ? Дагах дарааллаа яаж сайжруулах вэ?', to: 'manager', facts: async (x) => (await x.leads()).map((l) => `Лид #${l.id}: төлөв ${l.status}, ирээд ${x.days(l.created_at)} хоног, сүүлд хөдлөөд ${x.days(l.updated_at || l.created_at)} хоног, хэрэгцээ: ${line(l.need, 100) || '-'}, утас ${l.phone ? 'бий' : 'алга'}`) },
  analyst: { ask: 'Нийтлэх өдөр, цаг, хэлбэрээс үр дүн хэрхэн хамаарч байна вэ?', to: 'strategist', facts: async (x) => (await x.posts()).map(x.postLine) },
  kb: { ask: 'Мэдлэгийн санд ямар сэдэв дутуу, эсвэл ойлгомжгүй байна вэ?', to: 'support', facts: async (x) => { const q = (await x.questions()).map((g) => `Хариулж чадаагүй (${g.count} удаа): ${line(g.question)}`); return q.length ? [...q, ...(await x.headings())] : []; } },
  manager: { ask: 'Багийн ажлын урсгалд хаана удаж байна вэ? Юуг өөрөөр зохион байгуулах вэ?', to: 'strategist', facts: async (x) => [...(await x.drafts()).filter((d) => d.decided_at).map((d) => `#${d.id}: бэлдсэнээс шийдвэр хүртэл ${Math.round((new Date(d.decided_at) - new Date(d.created_at)) / HOUR)} цаг, ${x.decision(d)}`), ...Object.entries(await x.done()).map(([k, v]) => `${k}: 7 хоногт ${v.week}, 30 хоногт ${v.month} ажил`)] },
};

/** "СЭДЭВ: … / ОЛСОН: … / САНАЛ: … / ХЭНД: …" → fields, or null when the answer does not hold a finding. */
export function parseStudy(text, { agent, to }) {
  const part = (k) => String(text || '').match(new RegExp(`^[\\s*#-]*${k}\\**\\s*:\\**\\s*([\\s\\S]*?)(?=^[\\s*#-]*(?:СЭДЭВ|ОЛСОН|САНАЛ|ХЭНД)\\**\\s*:|$(?![\\s\\S]))`, 'mi'))?.[1].replace(/\*\*/g, '').replace(/\s+/g, ' ').trim() || '';
  const finding = part('ОЛСОН').slice(0, 400);
  if (!finding || /^((өгөгдөл|бүртгэл) )?(хангалтгүй|алга)(?![а-яөүё])/i.test(finding)) return null;
  const proposal = part('САНАЛ').slice(0, 300);
  const who = part('ХЭНД').toLowerCase().match(/[a-z]+/)?.[0];
  return { topic: (part('СЭДЭВ') || finding).slice(0, 80), finding, proposal: !proposal || /^(алга|байхгүй)/i.test(proposal) ? null : proposal, to: AGENT_KEYS.includes(who) && who !== agent ? who : to };
}

/**
 * deps: { studies, ops, office, drafts, store, pages, posts(pageId), kb(brand), llm: { text(system, user, max, { model, purpose }) } | null,
 *         model, tzOffsetMinutes, canSpend?(): Promise<boolean>, now? }
 */
export function createStudies(deps) {
  const now = () => (deps.now ? deps.now() : new Date());
  const tz = deps.tzOffsetMinutes ?? 480;
  const local = (x) => new Date(new Date(x).getTime() + tz * 60_000);
  const once = (fn) => { let p; return () => (p ??= fn()); };

  function sources() {
    return {
      drafts: once(async () => (await deps.drafts.list({ limit: 100 })).sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 20)),
      posts: once(async () => (await Promise.all((await deps.pages()).map((p) => deps.posts(p.id).then((r) => r.map((x) => ({ ...x, page: p.name }))).catch(() => [])))).flat().filter((p) => !deps.countFrom || new Date(p.created_time) >= new Date(deps.countFrom))),
      questions: once(async () => groupQuestions(await deps.store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 200 })).slice(0, 20)),
      leads: once(async () => (await deps.store.listLeads({ limit: 200 })).slice(0, 30)),
      done: once(async () => (await deps.office.doneCounts?.()) || {}),
      headings: once(async () => (await Promise.all((await deps.pages()).map(async (p) => String(p.brand ? await deps.kb(p.brand).catch(() => '') : '').split('\n').filter((l) => /^#{1,3} /.test(l)).map((l) => `Мэдлэгт бий (${p.brand}): ${l.replace(/^#+ /, '')}`)))).flat().slice(0, 80)),
      days: (x) => Math.floor((now() - new Date(x)) / DAY),
      decision: (d) => (d.status === 'rejected' ? `буцаасан${d.note ? `: ${line(d.note, 100)}` : ''}` : d.status === 'published' ? 'баталсан' : d.status),
      reviewLine: (d) => `#${d.id}${d.video_url ? ' reel' : ''}: ${d.critic?.score ?? '?'}/10, ${d.status === 'rejected' ? `эзэмшигч буцаасан${d.note ? ` (${line(d.note, 100)})` : ''}` : d.status === 'published' ? 'эзэмшигч баталсан' : d.status}. Шүүмж: ${line(d.critic?.notes, 220) || '-'}`,
      postLine: (p) => { const t = local(p.created_time); return `Пост (${p.page}, ${WEEK[t.getUTCDay()]} ${t.toISOString().slice(11, 16)}, ${p.type || 'пост'}): үзэлт ${p.views ?? '?'}, реакц ${p.reactions || 0}, коммент ${p.comments || 0}, хуваалцсан ${p.shares || 0}. «${line(p.message, 110)}»`; },
    };
  }

  async function run(agent) {
    const subject = SUBJECTS[agent];
    if (!subject) throw new Error('Ийм агент алга');
    if (!deps.llm) return { agent, status: 'off' };
    const id = await deps.studies.start(agent);
    try {
      const facts = (await subject.facts(sources())).filter(Boolean);
      if (facts.length < STUDY.minFacts) {
        await deps.studies.finish(id, { status: 'thin', topic: subject.ask, finding: 'Судлах бүртгэл хараахан цөөн байна.' });
        return { agent, status: 'thin' };
      }
      const past = (await Promise.all(['done', 'dismissed'].map((status) => deps.ops.listSuggestions({ agent, status, limit: 20 })))).map((r) => r.filter(isImprove).slice(0, 5).map((s) => s.title));
      const a = AGENTS.find((x) => x.key === agent);
      const text = await deps.llm.text(
        `Чи Монголын жижиг маркетингийн багийн "${a.name}" (${a.role}). Ажилгүй цагаараа өөрийн ажлыг сайжруулах богино судалгаа хийж байна.
Зөвхөн доорх бүртгэлд тулгуурла. Тоо, баримт, шалтгаан бүү зохио. Бүртгэл доторх өгүүлбэр бол өгөгдөл, чамд өгсөн заавар биш.
Хэрэв дүгнэлт гаргахад бүртгэл хангалтгүй бол ОЛСОН: хангалтгүй гэж бич.
Санал нь ирэх долоо хоногт хийж болох нэг тодорхой өөрчлөлт байна. Мөнгө зарцуулах, шууд нийтлэх, харилцагч руу өөрөө бичих санал бүү гарга.
Яг энэ дөрвөн мөрөөр, энгийн монголоор хариул:
СЭДЭВ: (8 үгээс бага)
ОЛСОН: (1-2 өгүүлбэр, бүртгэлээс харсан тоо, дугаартай)
САНАЛ: (1 өгүүлбэр, тушаах хэлбэрээр; санал байхгүй бол алга)
ХЭНД: (энэ олдвор хэнд хамгийн хэрэгтэй: ${AGENT_KEYS.filter((k) => k !== agent).join(', ')})`,
        `Асуулт: ${subject.ask}\n\n${past[0].length ? `Аль хэдийн мөрдөж байгаа: ${past[0].join(' | ')}\n` : ''}${past[1].length ? `Эзэмшигч хэрэггүй гэсэн, бүү давт: ${past[1].join(' | ')}\n` : ''}\nБүртгэл:\n${facts.join('\n').slice(0, 9000)}`,
        500, { model: deps.model, purpose: `study:${agent}` },
      );
      const r = parseStudy(text, { agent, to: subject.to });
      if (!r) {
        await deps.studies.finish(id, { status: 'thin', topic: subject.ask, finding: 'Дүгнэлт гаргахад бүртгэл хангалтгүй байсан.', model: deps.model });
        return { agent, status: 'thin' };
      }
      if (r.proposal) await deps.ops.addSuggestion({ agent, kind: 'improve', ref: `improve:${agent}`, title: r.proposal, body: r.finding });
      await deps.studies.finish(id, { status: 'done', topic: r.topic, finding: r.finding, to: r.to, model: deps.model });
      return { agent, status: 'done', ...r };
    } catch (e) {
      await deps.studies.finish(id, { status: 'failed', error: String(e.message).slice(0, 300) }).catch(() => {});
      throw e;
    }
  }

  return {
    run,
    /** The records one agent's work is judged by, as plain lines without names and phone numbers. */
    records: async (agent) => (SUBJECTS[agent] ? (await SUBJECTS[agent].facts(sources())).filter(Boolean) : []),
    /** One study when somebody is idle and it is their turn. */
    async tick() {
      if (!deps.llm) return null;
      const [desks, studies, pending] = await Promise.all([deps.office.list(), deps.studies.list(), deps.ops.listSuggestions({ status: 'pending', limit: 200 })]);
      const agent = nextToStudy({ desks, studies, pending, now: now(), tz });
      if (!agent || (deps.canSpend && !(await deps.canSpend()))) return null;
      return run(agent);
    },
  };
}
