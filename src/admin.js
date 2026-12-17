// /admin: server-rendered dashboard to watch and steer the Messenger bot.
// Login with MCP_SECRET; the session is an HMAC-signed, HttpOnly cookie (12 hours).
// POST forms are protected by SameSite=Strict cookies plus an Origin/Referer check.
// Look and feel lives in src/admin/ui.js; every value from the database goes through esc().
import crypto from 'node:crypto';
import express from 'express';
import { costUsd } from './bot/pricing.js';
import { brandForPage } from './bot/brands.js';
import { LEAD_STATUSES, LEAD_STATUS_KEYS, responseStats, minutesLabel, mnt } from './bot/metrics.js';
import { PRICE_IMAGE_COUNT, ICE_ANSWER_DRAFTS, getIceAnswers, saveIceAnswers } from './bot/settings.js';
import { esc, fmtTime, ago, icon, layout, bare, flash, empty, kpi, avatar, barChart, legend } from './admin/ui.js';

export { barChart } from './admin/ui.js';

const SESSION_HOURS = 12;
const COOKIE = 'admin_session';
const ROLE = { user: 'Харилцагч', assistant: 'Бот', staff: 'Ажилтан', system: 'Систем' };
const KIND = { unknown: ['Мэдлэгт алга', 'bot'], handoff: ['Ажилтанд шилжсэн', 'human'], cap: ['AI хязгаар', 'bad'] };
const DAY = 86_400_000;

const sumCost = (rows) => rows.reduce((a, u) => a + (costUsd(u.model, u.input_tokens, u.output_tokens) || 0), 0);
const money = (v, d = 2) => `$${Number(v || 0).toFixed(d)}`;

// The last n local days (YYYY-MM-DD), oldest first.
function lastDays(n, tzMin) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.now() + tzMin * 60_000 - i * DAY).toISOString().slice(0, 10));
  return out;
}

/**
 * deps: { secret, sessionKey, store, messenger, actions, listPages, appId, tzOffsetMinutes, dailyCostUsd }
 */
export function createAdminRouter(deps) {
  const { secret, sessionKey, store, messenger, actions, settings, notify, listPages, appId = '', tzOffsetMinutes = 480, dailyCostUsd = 0 } = deps;
  const brandOf = deps.brandForPage || brandForPage;
  const r = express.Router();
  const t = (x) => fmtTime(x, tzOffsetMinutes);
  const rel = (x) => ago(x, tzOffsetMinutes);
  const dayStart = (offsetDays = 0) => {
    const d = new Date(Date.now() + tzOffsetMinutes * 60_000); d.setUTCHours(0, 0, 0, 0);
    return new Date(d.getTime() - tzOffsetMinutes * 60_000 - offsetDays * DAY);
  };

  const sign = (payload) => crypto.createHmac('sha256', sessionKey).update(`admin:${payload}`).digest('base64url');
  const makeSession = () => { const exp = String(Date.now() + SESSION_HOURS * 3600_000); return `${exp}.${sign(exp)}`; };
  const validSession = (v) => {
    const [exp, sig] = String(v || '').split('.');
    if (!exp || !sig) return false;
    const want = Buffer.from(sign(exp)); const got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got) && Number(exp) > Date.now();
  };
  const cookieOf = (req) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const setCookie = (res, value, maxAge) => res.setHeader('Set-Cookie',
    `${COOKIE}=${value}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`);

  r.use(express.urlencoded({ extended: false, limit: '64kb' }));
  r.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'same-origin'); next(); });

  // Same-origin check for every POST (CSRF defence on top of SameSite=Strict).
  // Behind Railway's proxy the public host may only be in X-Forwarded-Host. "Origin: null" (sent
  // under some referrer policies and privacy settings) says nothing, so the Referer is used then.
  // Login itself needs the secret, so it is not blocked when the browser gives no usable origin.
  r.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const hosts = new Set([req.get('host'), ...String(req.get('x-forwarded-host') || '').split(',')].map((h) => (h || '').trim().toLowerCase()).filter(Boolean));
    const origin = req.get('origin');
    const src = origin && origin !== 'null' ? origin : (req.get('referer') || '');
    if (!src) return req.path === '/admin/login' || !origin ? next() : res.status(403).send('Forbidden');
    let host;
    try { host = new URL(src).host.toLowerCase(); } catch { return res.status(403).send('Forbidden'); }
    return hosts.has(host) ? next() : res.status(403).send('Forbidden');
  });

  r.get('/admin/login', (req, res) => res.send(bare('Нэвтрэх', `<div class="login"><div class="card">
    <div class="brand" style="padding:0 0 18px"><div class="logo">C</div><div><b>Chipmo</b><span>Messenger ботын удирдлага</span></div></div>
    ${req.query.err ? '<div class="flash err">Нууц үг буруу байна.</div>' : ''}
    <form method="post" action="/admin/login" class="stack"><label class="muted" for="s">Нууц үг (MCP_SECRET)</label>
    <input id="s" type="password" name="secret" autocomplete="current-password" required autofocus>
    <button style="width:100%;justify-content:center">Нэвтрэх</button></form></div></div>`)));

  r.post('/admin/login', (req, res) => {
    const ok = secret && crypto.timingSafeEqual(
      crypto.createHash('sha256').update(String(req.body.secret || '')).digest(),
      crypto.createHash('sha256').update(String(secret)).digest(),
    );
    if (!ok) return res.redirect(303, '/admin/login?err=1');
    setCookie(res, makeSession(), SESSION_HOURS * 3600);
    return res.redirect(303, '/admin');
  });

  r.use('/admin', (req, res, next) => (validSession(cookieOf(req)) ? next() : res.redirect(303, '/admin/login')));

  r.post('/admin/logout', (req, res) => { setCookie(res, '', 0); res.redirect(303, '/admin/login'); });

  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) {
      console.error('[admin]', e.message);
      res.status(500).send(layout('Алдаа', `<div class="flash err">${esc(e.message)}</div>`));
    }
  };
  const back = (res, url, kind, msg) => res.redirect(303, `${url}${url.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}`);

  // Sidebar counters: chats waiting for staff and open questions.
  const badges = async () => {
    const [today, open] = await Promise.all([store.stats(dayStart()), store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 100 })]);
    return { chats: today.human_conversations || '', questions: open.length ? (open.length >= 100 ? '99+' : open.length) : '' };
  };
  const page = async (res, title, body, opts = {}) => res.send(layout(title, body, { ...opts, badges: await badges() }));

  const statusPill = (c) => (c.status === 'human'
    ? `<span class="pill human">Ажилтан${c.paused_until ? ` · ${esc(t(c.paused_until).slice(11))} хүртэл` : ''}</span>`
    : '<span class="pill bot">Бот</span>');
  const custName = (c) => `Харилцагч #${c.id}`;
  const shortPill = (c) => (c.status === 'human' ? '<span class="pill human">Ажилтан</span>' : '<span class="pill bot">Бот</span>');

  // ---------- Overview ----------
  r.get('/admin', wrap(async (req, res) => {
    const today0 = dayStart(); const yest0 = dayStart(1); const sameTimeYesterday = new Date(Date.now() - DAY);
    const [today, yest, daily, dailyUse, recent, useToday, useYest, use30, openQ] = await Promise.all([
      store.stats(today0), store.stats(yest0, sameTimeYesterday), store.daily(14, tzOffsetMinutes), store.dailyUsage(14, tzOffsetMinutes),
      store.listConversations({ limit: 6 }), store.usageByModel(today0), store.usageByModel(yest0, sameTimeYesterday),
      store.usageByModel(new Date(Date.now() - 30 * DAY)), store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 5 }),
    ]);
    const [resp7, funnel] = await Promise.all([store.handoffAnswers(new Date(Date.now() - 7 * DAY)).then((x) => responseStats(x)), store.leadFunnel()]);
    const wonValue = funnel.find((x) => x.status === 'won')?.value || 0;
    const spent = sumCost(useToday);
    const days = lastDays(14, tzOffsetMinutes);
    const byDay = new Map(daily.map((d) => [d.day, d]));
    const costByDay = new Map();
    for (const u of dailyUse) costByDay.set(u.day, (costByDay.get(u.day) || 0) + (costUsd(u.model, u.input_tokens, u.output_tokens) || 0));
    const capPct = dailyCostUsd > 0 ? Math.min(100, (spent / dailyCostUsd) * 100) : 0;
    const hasData = days.some((d) => byDay.has(d));

    const kpis = `<div class="kpis k4">
      ${kpi('Харилцагчийн мессеж', today.user_messages, { now: today.user_messages, before: yest.user_messages })}
      ${kpi('Ботын хариулт', today.bot_messages, { now: today.bot_messages, before: yest.bot_messages })}
      ${kpi('Идэвхтэй чат', today.active_conversations, { href: '/admin/conversations', now: today.active_conversations, before: yest.active_conversations })}
      ${kpi('Шинэ лид', today.leads, { href: '/admin/leads', now: today.leads, before: yest.leads })}
      ${kpi('AI зардал', money(spent, 4), { now: spent, before: sumCost(useYest), goodUp: false })}
      ${kpi('Ажилтны хариу (медиан, 7 хоног)', minutesLabel(resp7.medianMin), { href: '/admin/conversations?status=human' })}
      ${kpi('Хариу хүлээж буй', resp7.waiting ? `${resp7.waiting} чат · ${minutesLabel(resp7.oldestWaitingMin)}` : 0, { href: '/admin/conversations?status=human' })}
      ${kpi('Бот авчирсан борлуулалт', mnt(wonValue), { href: '/admin/leads?status=won' })}</div>`;

    const cap = dailyCostUsd > 0 ? `<div class="card"><div class="row"><b class="grow">Өдрийн AI зардлын хязгаар</b><span class="muted">${money(spent)} / ${money(dailyCostUsd)}</span></div>
      <div class="meter${capPct >= 80 ? ' warn' : ''}" style="margin-top:10px"><span style="width:${capPct.toFixed(1)}%"></span></div>
      <p class="muted" style="margin:8px 0 0">Хязгаарт хүрвэл бот маргааш хүртэл AI ашиглахгүй, шинэ чатуудыг ажилтанд шилжүүлж Telegram-аар мэдэгдэнэ.</p></div>` : '';

    const charts = `<div class="cols">
      <div class="card chart"><h3>Мессеж <span class="muted">сүүлийн 14 хоног</span></h3>${legend(['Харилцагч', 'Бот'])}
        ${hasData ? barChart(days.map((d) => ({ label: d.slice(5), title: d, values: [byDay.get(d)?.user_messages || 0, byDay.get(d)?.bot_messages || 0] })), ['Харилцагч', 'Бот']) : empty(icon.chat, 'Мессеж алга')}</div>
      <div class="card chart"><h3>AI зардал, USD <span class="muted">сүүлийн 14 хоног</span></h3>${legend(['Зардал'])}
        ${hasData ? barChart(days.map((d) => ({ label: d.slice(5), title: d, values: [costByDay.get(d) || 0] })), ['Зардал'], (v) => (v === 0 ? '$0' : v >= 1 ? money(v) : v >= 0.1 ? money(v, 2) : v >= 0.01 ? money(v, 3) : `$${v.toFixed(4)}`)) : empty(icon.home, 'Зардал алга')}</div></div>`;

    const lists = `<div class="cols">
      <div class="card"><h3 class="row"><span class="grow">Хариулж чадаагүй асуултууд</span><a class="muted" href="/admin/questions">Бүгд</a></h3>
        ${openQ.length ? questionsTable(openQ, false) : empty(icon.check, 'Шийдэгдээгүй асуулт алга', 'Бот бүх асуултад мэдлэгийн сангаас хариулсан.')}</div>
      <div class="card"><h3 class="row"><span class="grow">Сүүлийн чатууд</span><a class="muted" href="/admin/conversations">Бүгд</a></h3>
        ${recent.length ? `<div class="list">${recent.map((c) => convItem(c)).join('')}</div>` : empty(icon.inbox, 'Чат алга')}</div></div>`;

    const usage = `<div class="cols">
      <div class="card"><h3>AI токен, загвараар</h3>${usageTable('Өнөөдөр', useToday)}<div style="height:12px"></div>${usageTable('Сүүлийн 30 хоног', use30)}
        <p class="muted" style="margin-bottom:0">Anthropic-ийн жагсаалтын үнээр тооцсон ойролцоо дүн. Үнэ өөрчлөгдвөл BOT_MODEL_PRICES-ээр засна.</p></div>
      <div class="card"><h3>Өдрөөр</h3><div class="tbl"><table><tr><th>Өдөр</th><th class="num">Харилцагч</th><th class="num">Бот</th><th class="num hide-m">AI дуудлага</th><th class="num">Зардал</th></tr>
        ${[...days].reverse().filter((d) => byDay.has(d)).map((d) => { const x = byDay.get(d); return `<tr><td>${esc(d)}</td><td class="num">${x.user_messages}</td><td class="num">${x.bot_messages}</td><td class="num hide-m">${x.ai_calls}</td><td class="num">${money(costByDay.get(d), 4)}</td></tr>`; }).join('')
          || '<tr><td colspan="5" class="muted">Мессеж алга</td></tr>'}</table></div></div></div>`;

    await page(res, 'Тойм', `${flash(req.query)}<div class="stack"><h2 style="margin:0;font-size:16px">Өнөөдөр</h2>${kpis}${cap}${charts}${lists}${usage}</div>`,
      { active: 'overview', sub: `Өнөөдөр, ${esc(t(new Date()).slice(0, 10))} · өчигдрийн мөн цагтай харьцуулсан` });
  }));

  const usageTable = (title, rows) => {
    let total = 0; let unknown = false;
    const body = rows.map((u) => {
      const c = costUsd(u.model, u.input_tokens, u.output_tokens);
      if (c === null) unknown = true; else total += c;
      return `<tr><td>${esc(u.model)}</td><td class="num">${u.calls}</td><td class="num hide-m">${u.input_tokens.toLocaleString('en-US')}</td><td class="num hide-m">${u.output_tokens.toLocaleString('en-US')}</td><td class="num">${c === null ? '?' : `$${c.toFixed(4)}`}</td></tr>`;
    }).join('');
    return `<div class="muted" style="font-weight:600;margin-bottom:4px">${esc(title)}</div><div class="tbl"><table><tr><th>Загвар</th><th class="num">Дуудлага</th><th class="num hide-m">Орох токен</th><th class="num hide-m">Гарах токен</th><th class="num">Зардал</th></tr>
      ${body || '<tr><td colspan="5" class="muted">Хэрэглээ алга</td></tr>'}
      ${rows.length ? `<tr><td><b>Нийт</b></td><td class="num">${rows.reduce((a, u) => a + u.calls, 0)}</td><td class="hide-m"></td><td class="hide-m"></td><td class="num"><b>$${total.toFixed(4)}${unknown ? '+' : ''}</b></td></tr>` : ''}</table></div>`;
  };

  const convItem = (c, sel = null, qs = '') => `<a class="item${sel === c.id ? ' on' : ''}" href="/admin/c/${c.id}${qs}">${avatar(c.psid || c.id, String(c.id).slice(-2))}
    <div class="main"><div class="t1"><b>${esc(custName(c))}</b>${shortPill(c)}<span class="muted">${esc(rel(c.updated_at))}</span></div>
    <div class="t2">${esc(c.page_name || c.page_id)} · ${esc((c.last_message || '').slice(0, 120)) || '(хоосон)'}</div></div></a>`;

  // ---------- Inbox: list on the left, the chosen chat on the right ----------
  const inbox = async (req, res, selId) => {
    const pages = await listPages();
    const pageId = pages.find((p) => p.id === req.query.page) ? req.query.page : null;
    const status = ['bot', 'human'].includes(req.query.status) ? req.query.status : null;
    const rows = await store.listConversations({ pageId, status, limit: 100 });
    const qsOf = (extra = {}) => { const p = new URLSearchParams({ ...(pageId ? { page: pageId } : {}), ...(status ? { status } : {}), ...extra }); const s = p.toString(); return s ? `?${s}` : ''; };
    const chip = (label, st) => `<a class="chip${(st || null) === status ? ' on' : ''}" href="/admin/conversations${(() => { const p = new URLSearchParams({ ...(pageId ? { page: pageId } : {}), ...(st ? { status: st } : {}) }).toString(); return p ? `?${p}` : ''; })()}">${esc(label)}</a>`;
    const listPane = `<div class="card listpane">
      <form method="get" action="/admin/conversations" class="row" style="padding:2px 2px 10px">${status ? `<input type="hidden" name="status" value="${esc(status)}">` : ''}
        <select name="page" onchange="this.form.submit()" aria-label="Пэйж"><option value="">Бүх пэйж</option>${pages.map((p) => `<option value="${esc(p.id)}"${p.id === pageId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <noscript><button class="sec">Шүүх</button></noscript></form>
      <div class="chips" style="padding:0 2px 10px">${chip('Бүгд', null)}${chip('Бот', 'bot')}${chip('Ажилтан хүлээж буй', 'human')}</div>
      <div class="list">${rows.map((c) => convItem(c, selId, qsOf())).join('') || empty(icon.inbox, 'Чат алга', status === 'human' ? 'Ажилтан хүлээж буй чат алга.' : 'Харилцагч бичихэд энд харагдана.')}</div></div>`;

    let convPane = `<div class="card convpane hide-m" style="display:grid;place-items:center">${empty(icon.chat, 'Чат сонгоно уу', 'Зүүн талын жагсаалтаас чатаа сонго.')}</div>`;
    let title = 'Чатууд';
    if (selId) {
      const c = await store.getConversation(selId);
      if (!c) return res.status(404).send(layout('Олдсонгүй', empty(icon.chat, 'Чат олдсонгүй'), { active: 'chats' }));
      const [msgs, leads] = await Promise.all([store.recentMessages(selId, 200), store.listLeads({ limit: 200 })]);
      const pageName = pages.find((p) => p.id === c.page_id)?.name || c.page_id;
      const myLeads = leads.filter((l) => l.page_id === c.page_id && l.psid === c.psid);
      title = custName(c);
      convPane = `<div class="card convpane">
        <div class="convhead"><a class="iconbtn only-m" href="/admin/conversations${qsOf()}" aria-label="Буцах">${icon.back}</a>${avatar(c.psid || c.id, String(c.id).slice(-2))}
          <div class="who"><b>${esc(custName(c))}</b> ${shortPill(c)}<div class="muted">${esc(pageName)}${c.status === 'human' && c.paused_until ? ` · бот ${esc(t(c.paused_until).slice(11))} хүртэл зогссон` : ''}</div></div>
          <div class="act">${c.status === 'human'
    ? `<form class="inline" method="post" action="/admin/c/${selId}/resume"><button><span class="hide-m">Ботыг үргэлжлүүлэх</span><span class="only-m">Бот асаах</span></button></form>`
    : `<form class="inline" method="post" action="/admin/c/${selId}/pause"><button class="sec"><span class="hide-m">Ботыг 24 цаг зогсоох</span><span class="only-m">Бот зогсоох</span></button></form>`}</div></div>
        ${myLeads.length ? `<div class="leadbar"><b>Лид:</b> ${myLeads.map((l) => `${esc(l.name || '-')} · ${esc(l.phone || '-')} · ${esc(l.company || '-')} · ${esc(l.need || '')} <span class="muted">${esc(t(l.created_at))}</span>`).join('<br>')}</div>` : ''}
        <div class="msgs">${msgs.map((m) => `<div class="msg ${esc(m.role)}"><span class="meta">${esc(ROLE[m.role] || m.role)} · ${esc(t(m.created_at))}</span>${esc(m.text)}</div>`).join('') || empty(icon.chat, 'Мессеж алга')}</div>
        <form class="composer" method="post" action="/admin/c/${selId}/reply"><textarea name="text" rows="1" maxlength="2000" required placeholder="Пэйжийн нэрээр хариу бичих…" title="⌘/Ctrl + Enter дарж илгээнэ"></textarea><button aria-label="Илгээх">${icon.send}<span class="hide-m">Илгээх</span></button></form>
        <details class="danger"><summary>Илгээсний дараа бот 24 цаг зогсоно. Харилцагч сүүлийн 24 цагт бичсэн байх ёстой. · Бусад үйлдэл</summary>
          <form method="post" action="/admin/c/${selId}/delete" onsubmit="return confirm('Энэ харилцагчийн бүх мессеж, лидийг бүрмөсөн устгах уу? Буцаах боломжгүй.')" class="row" style="margin-top:6px">
          <button class="danger">Харилцагчийн өгөгдлийг устгах</button><span>Зөвхөн харилцагч устгуулахыг хүссэн үед.</span></form></details></div>`;
    }
    await page(res, title, `${flash(req.query)}<div class="inbox${selId ? ' has-conv' : ''}">${listPane}${convPane}</div>`,
      { active: 'chats', sub: selId ? '' : `${rows.length} чат` });
  };

  r.get('/admin/conversations', wrap((req, res) => inbox(req, res, null)));
  r.get('/admin/c/:id', wrap((req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).send(layout('Олдсонгүй', empty(icon.chat, 'Чат олдсонгүй'), { active: 'chats' }));
    return inbox(req, res, id);
  }));

  r.post('/admin/c/:id/pause', wrap(async (req, res) => {
    const until = await actions.pause(Number(req.params.id));
    back(res, `/admin/c/${Number(req.params.id)}`, 'ok', `Бот ${t(until)} хүртэл зогслоо.`);
  }));
  r.post('/admin/c/:id/resume', wrap(async (req, res) => {
    await actions.resume(Number(req.params.id));
    back(res, `/admin/c/${Number(req.params.id)}`, 'ok', 'Бот дахин хариулна.');
  }));
  r.post('/admin/c/:id/reply', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const text = String(req.body.text || '').trim().slice(0, 2000);
    if (!text) return back(res, `/admin/c/${id}`, 'err', 'Хоосон мессеж илгээх боломжгүй.');
    try { await actions.replyManual(id, text); } catch (e) { return back(res, `/admin/c/${id}`, 'err', e.message); }
    return back(res, `/admin/c/${id}`, 'ok', 'Илгээлээ. Бот 24 цаг зогсоно.');
  }));
  r.post('/admin/c/:id/delete', wrap(async (req, res) => {
    const out = await store.deleteUserData(Number(req.params.id));
    if (!out) return back(res, '/admin/conversations', 'err', 'Чат олдсонгүй.');
    return back(res, '/admin/conversations', 'ok', `Устгалаа: ${out.messages} мессеж, ${out.leads} лид.`);
  }));

  // ---------- Leads: sales pipeline ----------
  const STATUS_LABEL = Object.fromEntries(LEAD_STATUSES);
  r.get('/admin/leads', wrap(async (req, res) => {
    const brand = ['chipmo', 'entry'].includes(req.query.brand) ? req.query.brand : null;
    const status = LEAD_STATUS_KEYS.includes(req.query.status) ? req.query.status : null;
    const leads = await store.listLeads({ brand, status, limit: 500 });
    if (req.query.format === 'csv') {
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
      res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
      return res.send(`\uFEFFdate,brand,name,phone,company,need,status,value_mnt,note\n${leads.map((l) => [t(l.created_at), l.brand, l.name, l.phone, l.company, l.need, STATUS_LABEL[l.status] || l.status, l.value_mnt ?? '', l.note].map(cell).join(',')).join('\n')}\n`);
    }
    const funnel = await store.leadFunnel(brand);
    const f = Object.fromEntries(funnel.map((x) => [x.status, x]));
    const total = funnel.reduce((a, x) => a + x.n, 0);
    const won = f.won?.n || 0; const lost = f.lost?.n || 0;
    const qs = (o) => { const p = new URLSearchParams({ ...(brand ? { brand } : {}), ...(status ? { status } : {}), ...o }); for (const [k, v] of [...p]) if (!v) p.delete(k); const x = p.toString(); return x ? `?${x}` : ''; };
    const chip = (label, key, val) => { const cur = key === 'brand' ? brand : status; return `<a class="chip${(val || null) === cur ? ' on' : ''}" href="/admin/leads${qs({ [key]: val || '' })}">${esc(label)}</a>`; };
    const kpis = `<div class="kpis k4">${LEAD_STATUSES.map(([k, label]) => kpi(label, f[k]?.n || 0, { href: `/admin/leads${qs({ status: k })}` })).join('')}
      ${kpi('Борлуулалтын дүн', mnt(f.won?.value || 0))}${kpi('Хөрвүүлэлт', won + lost ? `${Math.round((won / (won + lost)) * 100)}%` : '—')}</div>`;
    const row = (l) => `<tr><td class="muted" style="white-space:nowrap">${esc(t(l.created_at).slice(0, 10))}<div><span class="pill plain">${esc(l.brand)}</span></div></td>
      <td><b>${esc(l.name || '—')}</b>${l.phone ? `<div><a href="tel:${esc(String(l.phone).replace(/[^\d+]/g, ''))}">${esc(l.phone)}</a></div>` : ''}<div class="muted">${esc(l.company || '')}</div></td>
      <td>${esc(l.need || '')}${l.conversation_id ? ` <a class="muted" href="/admin/c/${l.conversation_id}">Чат</a>` : ''}</td>
      <td><form method="post" action="/admin/leads/${l.id}" class="leadform">
        <select name="status" aria-label="Төлөв" class="st-${esc(l.status)}">${LEAD_STATUSES.map(([k, label]) => `<option value="${k}"${k === l.status ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
        <input name="value" inputmode="numeric" placeholder="Дүн, ₮" value="${l.value_mnt ? esc(Math.round(l.value_mnt).toLocaleString('en-US')) : ''}" aria-label="Дүн">
        <input name="note" maxlength="300" placeholder="Тэмдэглэл" value="${esc(l.note || '')}" aria-label="Тэмдэглэл">
        <button class="sec">Хадгалах</button></form></td></tr>`;
    return page(res, 'Лидүүд', `${flash(req.query)}<div class="stack">${kpis}
      <div class="row"><div class="chips">${chip('Бүх брэнд', 'brand', null)}${chip('Chipmo', 'brand', 'chipmo')}${chip('Entry', 'brand', 'entry')}</div>
        <div class="chips">${chip('Бүх төлөв', 'status', null)}${LEAD_STATUSES.map(([k, label]) => chip(label, 'status', k)).join('')}</div></div>
      <div class="card">${leads.length ? `<div class="tbl"><table><tr><th>Огноо</th><th>Харилцагч</th><th>Хэрэгцээ</th><th style="min-width:min(560px,60vw)">Төлөв, дүн, тэмдэглэл</th></tr>${leads.map(row).join('')}</table></div>`
    : empty(icon.leads, 'Лид алга', status ? 'Энэ төлөвт лид алга.' : 'Харилцагч утас, нэрээ үлдээхэд бот энд нэмнэ.')}</div></div>`,
    { active: 'leads', sub: `Нийт ${total} лид · бот авчирсан борлуулалт ${esc(mnt(f.won?.value || 0))}`, actions: `<a class="btn sec" href="/admin/leads?format=csv${brand ? `&brand=${brand}` : ''}">${icon.csv}<span>CSV татах</span></a>` });
  }));

  r.post('/admin/leads/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    const status = LEAD_STATUS_KEYS.includes(req.body.status) ? req.body.status : null;
    if (!status) return back(res, '/admin/leads', 'err', 'Буруу төлөв.');
    const raw = String(req.body.value || '').replace(/[\s,₮]/g, '');
    if (raw && !/^\d{1,13}$/.test(raw)) return back(res, '/admin/leads', 'err', 'Дүнг тоогоор бичнэ үү.');
    const ok = await store.updateLead(id, { status, valueMnt: raw ? Number(raw) : null, note: String(req.body.note || '').trim().slice(0, 300) || null });
    return back(res, '/admin/leads', ok ? 'ok' : 'err', ok ? `Лид #${id}: ${STATUS_LABEL[status]}.` : 'Лид олдсонгүй.');
  }));

  // ---------- Questions the bot could not answer ----------
  const questionsTable = (rows, withResolve) => `<div class="tbl"><table><tr><th>Хэзээ</th><th>Асуулт</th><th class="hide-m">Тайлбар</th><th></th></tr>
    ${rows.map((e) => `<tr><td class="muted" style="white-space:nowrap">${esc(rel(e.created_at))}</td>
      <td><span class="pill ${KIND[e.kind]?.[1] || 'plain'}">${esc(KIND[e.kind]?.[0] || e.kind)}</span><div>${esc((e.question || '').slice(0, 300))}</div></td>
      <td class="muted hide-m">${esc(e.detail || '')}</td>
      <td style="white-space:nowrap">${e.conversation_id ? `<a href="/admin/c/${e.conversation_id}">Чат</a>` : ''}
      ${withResolve ? ` <form class="inline" method="post" action="/admin/questions/${e.id}/resolve"><button class="sec">${icon.check}<span class="hide-m">Шийдсэн</span></button></form>` : ''}</td></tr>`).join('')}</table></div>`;

  r.get('/admin/questions', wrap(async (req, res) => {
    const resolved = req.query.resolved === '1';
    const rows = await store.listEvents({ kinds: ['unknown', 'handoff', 'cap'], resolved, limit: 200 });
    await page(res, 'Асуултууд', `${flash(req.query)}<div class="stack">
      <div class="chips"><a class="chip${resolved ? '' : ' on'}" href="/admin/questions">Шийдээгүй</a><a class="chip${resolved ? ' on' : ''}" href="/admin/questions?resolved=1">Шийдсэн</a></div>
      <div class="card">${rows.length ? questionsTable(rows, !resolved) : empty(icon.check, resolved ? 'Шийдсэн асуулт алга' : 'Шийдэгдээгүй асуулт алга')}</div>
      <p class="muted">Бот зөвхөн мэдлэгийн сангаас (kb/) хариулдаг. Хариултыг тэнд нэмээд "Шийдсэн" дарна.</p></div>`,
    { active: 'questions', sub: 'Бот мэдээгүй, ажилтанд шилжүүлсэн асуултууд' });
  }));

  r.post('/admin/questions/:id/resolve', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    await store.resolveEvent(id);
    return back(res, '/admin/questions', 'ok', 'Шийдсэн гэж тэмдэглэлээ.');
  }));


  // ---------- Автомат хариулт: price images on first contact, private replies to comments ----------
  r.get('/admin/auto', wrap(async (req, res) => {
    const cfg = await settings.autoReply();
    const pages = (await listPages()).filter((p) => brandOf(p.id)?.priceOffer);
    const feedState = await Promise.all(pages.map(async (p) => {
      const d = await messenger.diagnose(p.id).catch((e) => ({ error: e.message }));
      const ours = (d.subscribed_apps || []).find((a) => a.name === 'pages-mcp' || String(a.id || '') === String(appId));
      return { p, ok: !!ours?.fields?.includes('feed'), error: d.error || d.subscribed_apps_error };
    }));
    const img = (n) => `<label><input type="checkbox" name="images" value="${n}"${cfg.images.includes(n) ? ' checked' : ''}><img loading="lazy" src="/media/bizpro/chipmo-une-sanal-${String(n).padStart(2, '0')}.png" alt="Зураг ${n}"><span class="n">${n}</span></label>`;
    await page(res, 'Автомат хариулт', `${flash(req.query)}<form method="post" action="/admin/auto" class="stack">
      <div class="card stack"><h3>Шинэ чат</h3>
        <label class="switch"><input type="checkbox" name="firstMessage"${cfg.firstMessage ? ' checked' : ''}><div><b>Анхны мессежид үнийн саналын зургуудыг явуулах</b>
          <span>Chipmo пэйжид анх бичсэн хүн, story-д хариулсан, Click-to-Messenger зар эсвэл "Мессеж илгээх" товч дарсан хүн бүрд ботын хариултын дараа очно.</span></div></label>
        <label class="field" style="max-width:260px"><span>Нэг хүнд хэдэн хоногт нэг удаа</span><input type="number" name="frequencyDays" min="1" max="90" value="${esc(cfg.frequencyDays)}"><small>1-90 хоног</small></label></div>
      <div class="card"><h3>Илгээх зургууд <span class="muted">${cfg.images.length}/${PRICE_IMAGE_COUNT} сонгосон</span></h3>
        <div class="imgs">${Array.from({ length: PRICE_IMAGE_COUNT }, (_, i) => img(i + 1)).join('')}</div>
        <p class="muted" style="margin-bottom:0">Бот "үнийн санал" гэж асуухад ч эдгээр зургууд л очно.</p></div>
      <div class="card stack"><h3>Пост, reel-ийн коммент</h3>
        <label class="switch"><input type="checkbox" name="comments"${cfg.comments ? ' checked' : ''}><div><b>Коммент бичсэн хүнд Messenger-ээр хариулах</b>
          <span>Boost-тэй, boost-гүй бүх пост, reel. Нэг коммент, нэг хүнд нэг пост дээр нэг л удаа. Хүн товчийг дарж хариулахад зургууд очно.</span></div></label>
        <label class="field"><span>Түлхүүр үгс</span><textarea name="keywords" rows="2" placeholder="үнэ, мэдээлэл, demo">${esc(cfg.keywords.join(', '))}</textarea><small>Таслалаар тусгаарлана. Хоосон бол бүх комментод хариулна.</small></label>
        <label class="field"><span>Messenger-ээр очих мессеж</span><textarea name="commentText" rows="3" maxlength="600">${esc(cfg.commentText)}</textarea></label>
        <label class="field" style="max-width:320px"><span>Товчны бичиг</span><input name="commentButton" maxlength="20" value="${esc(cfg.commentButton)}"><small>20 тэмдэгт хүртэл</small></label>
        <div class="note"><b>Анхаар:</b> Business Suite-ийн "Comment to message" автомат хариу (мэдээлэл, DEMO, +, 1) асаалттай бол тэр түлхүүр үгтэй комментод хүн хоёр мессеж авна. Аль нэгийг нь унтраана уу.</div>
        <div class="muted">${feedState.map((f) => `${esc(f.p.name)}: ${f.error ? esc(f.error) : f.ok ? '<span class="pill good">коммент холбогдсон</span>' : '<span class="pill human">коммент холбогдоогүй, хадгалахад холбоно</span>'}`).join(' · ') || 'Chipmo пэйж холбогдоогүй'}</div></div>
      <div class="row"><button>${icon.check}<span>Хадгалах</span></button></div></form>
      ${notifyCard(await (notify?.diagnose?.() ?? Promise.resolve({ configured: false })), notify?.lastResult?.())}`,
    { active: 'auto', sub: 'Үнийн саналын зургууд, коммент дээрх Messenger хариулт, Telegram мэдэгдэл' });
  }));

  const notifyCard = (d, last) => `<div class="card stack" style="margin-top:16px"><h3 class="row"><span class="grow">Telegram мэдэгдэл</span>${d.chat ? '<span class="pill good">Ажиллаж байна</span>' : '<span class="pill bad">Ажиллахгүй байна</span>'}</h3>
    <p class="muted" style="margin:0">Шинэ лид, ажилтанд шилжсэн чат, AI хязгаарын үед групп руу мэдэгдэл явуулна.</p>
    <div class="tbl"><table><tr><td class="muted" style="width:140px">Бот</td><td>${esc(d.bot || '—')}</td></tr>
      <tr><td class="muted">Групп</td><td>${d.chat ? `${esc(d.chat.title)} <span class="muted">${esc(d.chat.type)} · ${esc(d.chatId)}</span>` : esc(d.chatId || '—')}</td></tr>
      ${d.error ? `<tr><td class="muted">Алдаа</td><td style="color:var(--bad)">${esc(d.error)}</td></tr>` : ''}
      ${last ? `<tr><td class="muted">Сүүлийн мэдэгдэл</td><td>${last.ok ? 'амжилттай' : `<span style="color:var(--bad)">${esc(last.error || 'алдаа')}</span>`} <span class="muted">${esc(rel(last.at))}</span></td></tr>` : ''}</table></div>
    ${d.hint ? `<div class="note">${esc(d.hint)}</div>` : ''}
    <form method="post" action="/admin/notify/test"><button class="sec">Тест мессеж илгээх</button></form></div>`;

  r.post('/admin/notify/test', wrap(async (req, res) => {
    if (!notify) return back(res, '/admin/auto', 'err', 'Telegram тохируулаагүй байна.');
    const ok = await notify.send('✅ Chipmo бот: Telegram мэдэгдэл ажиллаж байна (самбараас тест).');
    return back(res, '/admin/auto', ok ? 'ok' : 'err', ok ? 'Тест мессеж групп руу явлаа.' : `Илгээж чадсангүй: ${notify.lastResult?.()?.error || 'тохиргоог шалгана уу'}`);
  }));

  r.post('/admin/auto', wrap(async (req, res) => {
    const b = req.body;
    const v = await settings.saveAutoReply({
      firstMessage: b.firstMessage === 'on', comments: b.comments === 'on',
      images: b.images ?? [], frequencyDays: b.frequencyDays, keywords: b.keywords, commentText: b.commentText, commentButton: b.commentButton,
    });
    let msg = 'Хадгаллаа.';
    if (v.comments) {
      // Comments arrive through the Page "feed" webhook: subscribe the price-offer pages to it.
      const pages = (await listPages()).filter((p) => brandOf(p.id)?.priceOffer);
      const failed = [];
      for (const p of pages) { try { await messenger.subscribePage(p.id, { feed: true }); } catch (e) { failed.push(`${p.name}: ${e.message}`); } }
      if (failed.length) return back(res, '/admin/auto', 'err', `Хадгаллаа, гэхдээ коммент холбож чадсангүй: ${failed.join('; ')}`);
      msg = 'Хадгаллаа. Chipmo пэйжүүдийг коммент хүлээн авахаар холболоо.';
    }
    return back(res, '/admin/auto', 'ok', msg);
  }));

  // ---------- Pages: webhook apps, thread owners, ice breakers ----------
  r.get('/admin/pages', wrap(async (req, res) => {
    const pages = await listPages();
    const cur = pages.find((p) => p.id === req.query.page) || pages[0];
    if (!cur) return page(res, 'Пэйжүүд', `<div class="card">${empty(icon.pages, 'Пэйж холбогдоогүй байна')}</div>`, { active: 'pages' });
    const [d, threads] = await Promise.all([
      messenger.diagnose(cur.id).catch((e) => ({ error: e.message })),
      messenger.recentThreads(cur.id, 10).catch((e) => ({ error: e.message })),
    ]);
    const ice = (d.messenger_profile?.ice_breakers?.[0]?.call_to_actions || []).map((x) => x.question);
    const saved = await getIceAnswers(store, cur.id);
    // Saved answers follow the questions by position; with nothing saved yet, offer drafts for known questions.
    const drafts = !saved.length && ice.some((q) => ICE_ANSWER_DRAFTS[q]);
    const answers = saved.length ? ice.map((q, i) => (saved[i]?.question === q ? saved[i] : saved.find((a) => a.question === q) || {}))
      : ice.map((q) => ICE_ANSWER_DRAFTS[q] || {});
    const ours = (d.subscribed_apps || []).some((a) => a.name === 'pages-mcp' || String(a.id || '') === String(appId));
    const owner = (th) => (th.owner_error ? `<span class="muted">${esc(th.owner_error)}</span>`
      : !th.owner_app_id ? '<span class="pill plain">Пэйжийн inbox</span>' : th.owner_app_id === String(appId) ? '<span class="pill good">Манай бот</span>' : `<span class="pill human">Өөр апп ${esc(th.owner_app_id)}</span>`);
    await page(res, 'Пэйжүүд', `${flash(req.query)}<div class="stack">
      <div class="chips">${pages.map((p) => `<a class="chip${p.id === cur.id ? ' on' : ''}" href="/admin/pages?page=${esc(p.id)}">${esc(p.name)}</a>`).join('')}</div>
      <div class="card"><h3 class="row"><span class="grow">${esc(cur.name)} <span class="muted">${esc(cur.id)}</span></span>${d.error ? '' : ours ? '<span class="pill good">Бот холбогдсон</span>' : '<span class="pill bad">Бот холбогдоогүй</span>'}</h3>
        <p style="margin-top:0"><span class="muted">Webhook-д холбогдсон апп:</span> ${d.error ? esc(d.error) : (d.subscribed_apps || []).map((a) => `${esc(a.name)} <span class="muted">[${esc((a.fields || []).join(', '))}]</span>`).join('; ') || 'алга'}</p>
        <form method="post" action="/admin/pages/${esc(cur.id)}/subscribe"><button class="sec">Ботыг энэ пэйжид холбох</button></form></div>
      <div class="cols">
        <div class="card"><h3>Сүүлийн чатыг хэн барьж байна</h3>${threads.error ? `<p class="muted">${esc(threads.error)}</p>` : threads.length ? `<div class="tbl"><table><tr><th>Харилцагч</th><th>Шинэчлэгдсэн</th><th>Удирдаж буй</th><th></th></tr>
        ${threads.map((th) => `<tr><td>${esc(th.name || '')}</td><td class="muted">${esc(rel(th.updated_time))}</td><td>${owner(th)}</td>
          <td>${th.psid && th.owner_app_id && th.owner_app_id !== String(appId) ? `<form class="inline" method="post" action="/admin/pages/${esc(cur.id)}/take"><input type="hidden" name="psid" value="${esc(th.psid)}"><button class="sec">Бот руу</button></form>` : ''}</td></tr>`).join('')}</table></div>` : empty(icon.chat, 'Чат алга')}</div>
        <div class="card"><h3>Санал болгох асуултууд</h3><p class="muted" style="margin-top:-6px">Шинэ чат нээсэн хүнд харагдана. 4 хүртэл, тус бүр 80 тэмдэгт. Асуултыг хоосон орхивол устна.
          Хариултыг бичвэл хүн тухайн асуултыг дарахад бот яг тэр хариултыг AI-гүйгээр илгээнэ; хоосон бол AI хариулна.</p>
          ${drafts ? '<div class="note" style="margin-bottom:12px">Хариултуудыг мэдлэгийн сангаас ноорог болгон бөглөлөө. Засаад "Хадгалах" дарахад идэвхжинэ.</div>' : ''}
          <form method="post" action="/admin/pages/${esc(cur.id)}/ice" class="stack">${[0, 1, 2, 3].map((i) => `<div class="stack" style="border:1px solid var(--border);border-radius:10px;padding:12px">
            <input name="q${i}" maxlength="80" value="${esc(ice[i] || '')}" placeholder="Асуулт ${i + 1}" aria-label="Асуулт ${i + 1}">
            <textarea name="a${i}" rows="5" maxlength="1000" placeholder="Тогтмол хариулт (хоосон бол AI хариулна)" aria-label="Хариулт ${i + 1}">${esc(answers[i]?.text || '')}</textarea>
            ${brandOf(cur.id)?.priceOffer ? `<label class="row muted" style="gap:8px;cursor:pointer"><input type="checkbox" name="img${i}" style="width:auto"${answers[i]?.images ? ' checked' : ''}>Үнийн саналын зургуудыг хамт илгээх</label>` : ''}</div>`).join('')}
            <div><button>Хадгалах</button></div></form></div>
      </div></div>`, { active: 'pages' });
  }));

  const pageGuard = async (id) => (await listPages()).find((p) => p.id === id);
  r.post('/admin/pages/:id/ice', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const rows = [0, 1, 2, 3].map((i) => ({ question: String(req.body[`q${i}`] || '').trim(), text: String(req.body[`a${i}`] || '').trim(), images: req.body[`img${i}`] === 'on' }))
      .filter((x) => x.question);
    const qs = rows.map((x) => x.question);
    if (qs.some((q) => q.length > 80)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Асуулт 80 тэмдэгтээс хэтэрсэн байна.');
    if (rows.some((x) => x.text.length > 1000)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Хариулт 1000 тэмдэгтээс хэтэрсэн байна.');
    try { await messenger.setIceBreakers(p.id, qs); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    // The n-th question is sent as payload ICE_n, so answers are saved in the same order.
    await saveIceAnswers(store, p.id, rows);
    const n = rows.filter((x) => x.text).length;
    return back(res, `/admin/pages?page=${p.id}`, 'ok', `Асуултуудыг хадгаллаа${n ? `, ${n} тогтмол хариулттай` : ''}.`);
  }));
  r.post('/admin/pages/:id/take', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const psid = String(req.body.psid || '');
    if (!/^\d+$/.test(psid)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Буруу хүсэлт.');
    try { await messenger.takeThreadControl(p.id, psid); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    return back(res, `/admin/pages?page=${p.id}`, 'ok', 'Чатыг бот руу шилжүүллээ.');
  }));
  r.post('/admin/pages/:id/subscribe', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const feed = !!(brandOf(p.id)?.priceOffer && (await settings?.autoReply())?.comments);
    try { await messenger.subscribePage(p.id, { feed }); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    return back(res, `/admin/pages?page=${p.id}`, 'ok', 'Холболоо.');
  }));

  return r;
}
