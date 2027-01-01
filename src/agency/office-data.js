// Everything the office scene shows, as plain JSON: who is doing what, what waits for a person, the week's
// wall of posts, customers waiting for staff, post results and the morning picture report.
// Read only. Posts and their pictures are sent to the owner alone, like the approvals page.
import { AGENTS, AGENT_STATUSES } from './office.js';
import { criticWarns } from './drafts.js';
import { isImprove } from './ops.js';
import { exchanges } from './talk.js';
import { BOOST_STATUSES } from './boosts.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const QUIET_AFTER = 7 * DAY; // no status for this long: said in words on the desk
const WORK_FRESH = 3 * HOUR; // "working" older than this is not shown as typing
const PICTURE_KEPT = 13 * DAY; // posters are deleted from the server after 14 days
const WEEKDAY = ['Ня', 'Да', 'Мя', 'Лх', 'Пү', 'Ба', 'Бя'];
const READING = 3 * DAY; // a study this recent is what an idle agent is shown with

export function span(ms) {
  const m = Math.max(0, Math.floor(ms / MIN));
  if (m < 60) return `${m} мин`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} цаг`;
  return `${Math.floor(m / 1440)} хоног`;
}

/**
 * Pose of one agent. needs = decisions of this agent that wait for the viewer; study = its latest study;
 * idea = it has an improvement to propose.
 */
export function poseOf(row, { needs = 0, study = null, idea = false, now = Date.now() } = {}) {
  if (needs > 0) return { pose: 'hand', word: 'Таныг хүлээж байна' };
  const age = row ? now - new Date(row.updated_at).getTime() : Infinity;
  if (row?.status === 'working' && age < WORK_FRESH) return { pose: 'work', word: 'Ажиллаж байна' };
  if (study?.status === 'working' && now - new Date(study.created_at) < 10 * MIN) return { pose: 'study', word: 'Судалж байна' };
  if (idea) return { pose: 'idea', word: 'Санаа гаргасан' };
  const read = study?.finished_at && study.status !== 'failed' ? now - new Date(study.finished_at).getTime() : Infinity;
  if (read < READING && read < age) return { pose: 'study', word: read < MIN ? 'Сая судалсан' : `${span(read)} өмнө судалсан` };
  if (!row) return { pose: 'rest', word: 'Ажил хүлээж байна' };
  if (age > QUIET_AFTER) return { pose: 'rest', word: `${span(age)} ажилгүй` };
  if (row.status === 'working') return { pose: 'rest', word: `${span(age)} шинэчлээгүй` };
  if (row.status === 'done') return { pose: 'done', word: 'Дууссан' };
  return { pose: 'rest', word: row.status === 'waiting' ? 'Хүлээж байна' : AGENT_STATUSES[row.status] || 'Сул' };
}

const asked4kb = (events) => events.filter((e) => e.kind === 'unknown');
const hasPicture = (d) => !d.video_url && (d.image_urls || []).length > 0;
const firstLine = (s) => String(s || '').split('\n').find((x) => x.trim())?.trim().slice(0, 90) || '';

/**
 * deps: { store, agency: { office, drafts, ops?, scheduled?(pageId) }, listPages, tzOffsetMinutes, dailyCostUsd, spentToday() }
 * Each source may fail on its own; that part of the office is then empty and the rest still shows.
 */
export async function buildOffice({ store, agency, listPages, tzOffsetMinutes: tz = 480, dailyCostUsd = 0, spentToday = async () => 0, owner = false, now = Date.now() }) {
  const failed = [];
  const get = async (name, fn, empty) => {
    try { return (await fn()) ?? empty; } catch (e) { console.error(`[admin/office] ${name}: ${e.message}`); failed.push(name); return empty; }
  };
  const local = (x) => new Date(new Date(x).getTime() + tz * MIN).toISOString();
  const today = local(now).slice(0, 10);
  const dayStart = Date.parse(`${today}T00:00:00Z`) - tz * MIN;

  const [rows, done, pending, drafts, approved, pages, suggestions, reports, events, asked, leads, recent, yesterday, spent, handed, studies, messages, everyDraft, unseen, tasks, money] = await Promise.all([
    get('agents', () => agency.office.list(), []),
    get('done', () => agency.office.doneCounts?.(), {}),
    get('pending', () => agency.drafts.countPending(), 0),
    owner ? get('posts', () => agency.drafts.list({ status: 'pending', limit: 30 }), []) : [],
    get('wall', () => agency.drafts.list({ status: 'published', limit: 50 }), []),
    get('pages', () => listPages(), []),
    get('proposals', () => agency.ops?.listSuggestions({ status: 'pending', limit: 100 }), []),
    get('results', () => agency.ops?.latestReports({ agent: 'analyst', limit: 1 }), []),
    get('questions', () => store.listEvents({ kinds: ['unknown'], resolved: false, limit: 100 }), []),
    get('waiting', () => store.handoffAnswers?.(new Date(now - 7 * DAY)), []),
    get('leads', () => store.listLeads?.({ limit: 500 }), []),
    get('chats', () => store.listConversations?.({ limit: 50 }), []),
    get('yesterday', () => store.stats(new Date(dayStart - DAY), new Date(dayStart)), {}),
    get('budget', () => spentToday(), 0),
    get('waiting', () => store.listEvents({ kinds: ['handoff', 'cap'], resolved: false, limit: 300 }), null),
    get('studies', () => agency.studyStore?.list({ days: 30 }), []),
    get('talk', () => agency.talk?.list({ days: 7 }), []),
    get('talk', () => agency.drafts.list({ limit: 100 }), []),
    owner ? get('chats', () => agency.chatStore?.unseen(), {}) : {},
    owner ? get('tasks', () => agency.tasks?.list({ open: true }), []) : [],
    owner ? get('boosts', () => agency.boosts?.view(), null) : null,
  ]);
  const pageName = new Map(pages.map((p) => [p.id, p.name]));
  const scheduled = (await Promise.all(pages.map((p) => get('scheduled', async () => (await agency.scheduled?.(p.id) || []).map((s) => ({ ...s, page_id: p.id })), [])))).flat();

  // ---------- The wall: seven days from today. Agency posts first, then posts scheduled elsewhere on Facebook.
  const wall = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.parse(`${today}T00:00:00Z`) + i * DAY);
    return { date: d.toISOString().slice(0, 10), day: WEEKDAY[d.getUTCDay()], num: d.getUTCDate(), today: i === 0, items: [] };
  });
  const onWall = (at, item) => wall.find((d) => d.date === local(at).slice(0, 10))?.items.push({ ...item, time: local(at).slice(11, 16) });
  const known = new Set();
  for (const d of approved) {
    const at = d.schedule_at || d.decided_at;
    if (!at) continue;
    for (const k of [d.result?.post_id, d.result?.video_id]) if (k) known.add(String(k));
    known.add(`${d.page_id}|${Math.round(new Date(at) / MIN)}`);
    onWall(at, owner ? { id: d.id, pic: hasPicture(d), reel: !!d.video_url, title: firstLine(d.caption), page: pageName.get(d.page_id) || d.brand || '' } : { reel: !!d.video_url });
  }
  for (const s of scheduled) {
    const at = Number(s.scheduled_publish_time) * 1000;
    if (!at || known.has(String(s.id)) || known.has(`${s.page_id}|${Math.round(at / MIN)}`)) continue;
    onWall(at, owner ? { title: firstLine(s.message) || 'Пост', page: pageName.get(s.page_id) || '' } : {});
  }
  for (const d of wall) d.items.sort((a, b) => a.time.localeCompare(b.time));

  // ---------- Customers a person has to answer, the one whose 24 hours end first in front.
  const answered = new Map();
  for (const a of asked) if (a.conversation_id) answered.set(a.conversation_id, a); // the newest hand-off of a chat counts
  const leadOf = new Map(leads.filter((l) => l.conversation_id && l.name).map((l) => [l.conversation_id, l.name]));
  // A hand-off marked resolved on the questions page no longer waits here either.
  const unresolved = handed && new Set(handed.map((e) => e.conversation_id));
  const open = [...answered.values()].filter((a) => !a.answered && (!unresolved || unresolved.has(a.conversation_id)));
  const waiting = (await Promise.all(open.slice(-30).map((a) => get('window', async () => {
    const last = await store.lastUserMessageAt(a.conversation_id);
    const left = last ? Math.max(0, new Date(last).getTime() + DAY - now) : 0;
    return { id: a.conversation_id, name: leadOf.get(a.conversation_id) || `Харилцагч #${a.conversation_id}`, left: left ? span(left) : '', hours: Math.round(left / HOUR * 10) / 10, waited: span(now - new Date(a.asked)), text: String(recent.find((c) => c.id === a.conversation_id)?.last_message || '').slice(0, 300) };
  }, null)))).filter(Boolean).sort((a, b) => (a.hours || 99) - (b.hours || 99));
  const talking = recent.filter((c) => c.status === 'bot' && now - new Date(c.updated_at) < HOUR).length;

  // ---------- Proposals of the sales and knowledge agents
  const mine = (key) => suggestions.filter((s) => s.agent === key && !isImprove(s)).map((s) => ({ id: s.id, title: s.title, body: s.body, lead: !!s.ref?.startsWith('lead:') }));
  const proposals = { sales: mine('sales'), kb: mine('kb') };

  // ---------- Boosts: the owner's alone, they are about money
  const when = (x) => (x ? local(x).slice(5, 16).replace('-', '/').replace('T', ' ') : '');
  const boostRow = (b) => ({
    id: b.id, rev: b.rev, page: b.page_name, text: b.post_text, url: /^https:\/\//.test(b.post_url || '') ? b.post_url : '', image: /^(https:\/\/|data:image\/)/.test(b.post_image || '') ? b.post_image : '',
    reason: b.reason || '', cents: b.budget_cents, days: b.days, ageMin: b.age_min, ageMax: b.age_max, status: b.status, word: BOOST_STATUSES[b.status] || b.status,
    ends: when(b.end_at), spend: b.spend_cents, reach: b.reach, chats: b.chats, delivery: b.delivery || '', read: when(b.synced_at), error: b.error || '',
  });
  const boostsIn = (...st) => (money?.rows || []).filter((b) => st.includes(b.status)).map(boostRow);
  const boosts = money && {
    missing: money.missing, most: money.limits?.boostCents ?? null, month: money.limits?.monthCents ?? null, used: money.usedCents, soon: !!money.link?.soon,
    pending: boostsIn('pending'), running: boostsIn('starting', 'running', 'unknown'), past: boostsIn('stopped', 'finished', 'declined', 'failed').slice(0, 5),
  };

  // ---------- Agents
  // Studies and improvements quote posts, so their text is the owner's, like the posts. Everyone sees that they exist.
  const studyOf = new Map();
  for (const s of studies) if (!studyOf.has(s.agent)) studyOf.set(s.agent, s);
  const ideaOf = new Map(suggestions.filter(isImprove).map((s) => [s.agent, s]));
  const by = new Map(rows.map((x) => [x.agent, x]));
  const needs = { manager: owner ? pending : 0, sales: proposals.sales.length, kb: proposals.kb.length || events.length, analyst: boosts?.pending.length || 0 };
  const lines = {
    manager: pending ? `${pending} пост ${owner ? 'таны' : 'эзэмшигчийн'} шийдвэр хүлээж байна` : '',
    sales: proposals.sales.length ? `${proposals.sales.length} лидийг дагах санал` : '',
    kb: proposals.kb.length ? `${proposals.kb.length} мэдлэг нэмэх санал` : events.length ? `Бот ${events.length} асуултад хариулж чадаагүй` : '',
    analyst: boosts?.pending.length ? `${boosts.pending.length} бүүстийн санал таны шийдвэр хүлээж байна` : '',
  };
  const agents = AGENTS.map((a) => {
    const row = by.get(a.key);
    const study = studyOf.get(a.key) || null; const idea = ideaOf.get(a.key) || null;
    let p = poseOf(row, { needs: needs[a.key] || 0, study, idea: !!idea, now });
    if (a.key === 'support' && !row && (talking || p.pose === 'rest')) p = talking ? { pose: 'work', word: 'Ажиллаж байна' } : { pose: 'rest', word: 'Чат чимээгүй' };
    return {
      key: a.key, name: a.name, role: a.role, ...p, needs: needs[a.key] || 0,
      line: lines[a.key] || row?.task || (a.key === 'support' ? 'Messenger чат, комментод хариулна' : ''), note: row?.note || '',
      progress: p.pose === 'work' && Number.isFinite(row?.progress) ? Math.max(0, Math.min(100, row.progress)) : null,
      study: study && study.status !== 'failed' ? { ago: span(now - new Date(study.finished_at || study.created_at)), done: study.status === 'done', ...(owner ? { topic: study.topic || '', finding: study.finding || '' } : {}) } : null,
      idea: idea && owner ? { id: idea.id, title: idea.title, body: idea.body } : null,
      ago: row ? span(now - new Date(row.updated_at)) : '', week: done[a.key]?.week || 0,
      unread: unseen[a.key] || 0, todo: tasks.filter((x) => x.agent === a.key).length,
    };
  });

  // ---------- What they told each other in the last seven days. Staff see who talked, not the words about posts.
  const open4all = (x) => x.from === 'support' || x.from === 'sales';
  const byId = new Map(everyDraft.map((d) => [d.id, d]));
  const talk = exchanges({ drafts: everyDraft, leads, events: asked4kb(events), reports, suggestions, studies, messages, now, stamp: (x) => local(x).slice(5, 16).replace('-', '/').replace('T', ' ') })
    .map((x) => {
      const d = byId.get(x.draft_id); const at = new Date(x.at + tz * MIN);
      return {
        key: owner ? x.key : `${x.from}-${x.to}-${x.at}`, from: x.from, to: x.to, when: `${WEEKDAY[at.getUTCDay()]} ${at.toISOString().slice(11, 16)}`,
        text: owner || open4all(x) ? x.text : '', reply: owner ? x.reply || '' : '',
        ...(owner && d ? { id: d.id, pic: hasPicture(d) && now - new Date(d.created_at) < PICTURE_KEPT, reel: !!d.video_url } : {}),
      };
    });

  // ---------- Posts that wait for the owner, the nearest first
  const posts = drafts.map((d) => ({
    id: d.id, page: pageName.get(d.page_id) || d.brand || d.page_id, caption: d.caption || '', images: (d.image_urls || []).filter((u) => /^(https:\/\/|data:image\/)/.test(u)),
    video: /^https:\/\//.test(d.video_url || '') ? d.video_url : null, pic: hasPicture(d), at: d.schedule_at ? local(d.schedule_at).slice(0, 16) : '',
    idea: d.idea || '', score: d.critic?.score ?? null, notes: d.critic?.notes || '', warn: criticWarns(d.critic),
  })).sort((a, b) => (a.at || '9').localeCompare(b.at || '9'));

  // ---------- Results of the last weekly report, matched to our pictures
  const report = reports[0];
  const byPost = new Map(approved.filter((d) => d.result?.post_id || d.result?.video_id).map((d) => [String(d.result.post_id || d.result.video_id), d]));
  const results = report ? {
    at: local(report.created_at).slice(5, 10).replace('-', '/'),
    items: (report.data?.pages || []).flatMap((p) => p.best || []).map((b) => {
      const d = byPost.get(String(b.id));
      return { value: b.views ?? b.engagement ?? 0, unit: b.views === null || b.views === undefined ? 'оролцоо' : 'үзэлт', title: firstLine(b.text), ...(owner && d ? { id: d.id, pic: hasPicture(d) && now - new Date(d.decided_at || d.updated_at) < PICTURE_KEPT } : {}) };
    }).sort((a, b) => b.value - a.value).slice(0, 4),
  } : null;

  return {
    owner, study: owner && !!agency.study, chat: owner && !!agency.chat, clock: now + tz * MIN, hour: Number(local(now).slice(11, 13)), failed: [...new Set(failed)],
    hands: agents.filter((a) => a.pose === 'hand').length, ideas: agents.filter((a) => a.pose === 'idea').length, agents, talk, pending, posts, wall,
    waiting: waiting.slice(0, 12), talking, proposals, questions: events.slice(0, 20).map((e) => String(e.question || '').slice(0, 200)),
    budget: dailyCostUsd > 0 ? Math.max(0, Math.round(100 - (spent / dailyCostUsd) * 100)) : null,
    results, boosts,
    yesterday: { people: yesterday.active_conversations || 0, leads: yesterday.leads || 0 },
  };
}
