// /admin: a small server-rendered dashboard to watch and steer the Messenger bot.
// Login with MCP_SECRET; the session is an HMAC-signed, HttpOnly cookie (12 hours).
// POST forms are protected by SameSite=Strict cookies plus an Origin/Referer check.
import crypto from 'node:crypto';
import express from 'express';
import { costUsd } from './bot/pricing.js';

const SESSION_HOURS = 12;
const COOKIE = 'admin_session';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (t, tzMin = 480) => {
  if (!t) return '';
  const d = new Date(new Date(t).getTime() + tzMin * 60_000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
};
const ROLE = { user: 'Харилцагч', assistant: 'Бот', staff: 'Ажилтан', system: 'Систем' };

function layout(title, body, { nav = true } = {}) {
  return `<!doctype html><html lang="mn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Бот удирдлага</title>
<style>
:root{--b:#dadde1;--m:#65676b;--a:#1877f2;--bg:#f0f2f5}
*{box-sizing:border-box}body{font:15px/1.45 system-ui,sans-serif;margin:0;background:var(--bg);color:#1c1e21}
header{background:#fff;border-bottom:1px solid var(--b);padding:10px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header b{margin-right:8px}header a{color:#1c1e21;text-decoration:none}header a:hover{color:var(--a)}
main{max-width:1100px;margin:0 auto;padding:16px}
.card{background:#fff;border:1px solid var(--b);border-radius:8px;padding:14px;margin-bottom:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.stat{background:#fff;border:1px solid var(--b);border-radius:8px;padding:10px}.stat b{display:block;font-size:22px}
table{width:100%;border-collapse:collapse}td,th{padding:6px 8px;border-bottom:1px solid var(--b);text-align:left;vertical-align:top}
th{font-size:13px;color:var(--m);font-weight:600}.muted{color:var(--m);font-size:13px}
.pill{display:inline-block;border-radius:10px;padding:1px 8px;font-size:12px}.bot{background:#e7f3ff;color:#0a58ca}.human{background:#fff4e5;color:#9a5b00}
.msg{padding:8px 10px;border-radius:8px;margin:6px 0;max-width:80%;white-space:pre-wrap}
.user{background:#f0f2f5}.assistant{background:#e7f3ff;margin-left:auto}.staff{background:#e9f7ef;margin-left:auto}.system{background:#fff4e5}
button,.btn{background:var(--a);color:#fff;border:0;border-radius:6px;padding:7px 12px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
button.sec{background:#e4e6eb;color:#1c1e21}button.danger{background:#d93025}
textarea,input,select{font:inherit;padding:6px;border:1px solid var(--b);border-radius:6px;width:100%}
form.inline{display:inline}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.flash{padding:8px 12px;border-radius:6px;margin-bottom:12px}.ok{background:#e9f7ef}.err{background:#fdecea}
</style>
${nav ? `<header><b>Бот удирдлага</b><a href="/admin">Тойм</a><a href="/admin/conversations">Чатууд</a><a href="/admin/leads">Лидүүд</a><a href="/admin/pages">Пэйжүүд</a>
<form class="inline" method="post" action="/admin/logout" style="margin-left:auto"><button class="sec">Гарах</button></form></header>` : ''}
<main>${body}</main></html>`;
}

const flash = (q) => (q.ok ? `<div class="flash ok">${esc(q.ok)}</div>` : '') + (q.err ? `<div class="flash err">${esc(q.err)}</div>` : '');
const statusPill = (c) => (c.status === 'human'
  ? `<span class="pill human">Ажилтан${c.paused_until ? ` ${esc(fmtTime(c.paused_until))} хүртэл` : ''}</span>`
  : '<span class="pill bot">Бот</span>');

/**
 * deps: { secret, sessionKey, store, messenger, actions, listPages, appId, tzOffsetMinutes, iceBreakerMax }
 */
export function createAdminRouter(deps) {
  const { secret, sessionKey, store, messenger, actions, listPages, appId = '', tzOffsetMinutes = 480 } = deps;
  const r = express.Router();
  const t = (x) => fmtTime(x, tzOffsetMinutes);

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

  r.get('/admin/login', (req, res) => res.send(layout('Нэвтрэх', `<div class="card" style="max-width:380px;margin:60px auto">
    <h2>Бот удирдлага</h2>${req.query.err ? '<div class="flash err">Нууц үг буруу байна.</div>' : ''}
    <form method="post" action="/admin/login"><p><input type="password" name="secret" placeholder="MCP_SECRET" autocomplete="current-password" required></p><button>Нэвтрэх</button></form></div>`, { nav: false })));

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
    try { await fn(req, res); } catch (e) { console.error('[admin]', e.message); res.status(500).send(layout('Алдаа', `<div class="flash err">${esc(e.message)}</div>`)); }
  };
  const back = (res, url, kind, msg) => res.redirect(303, `${url}${url.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}`);

  // ---------- Overview ----------
  r.get('/admin', wrap(async (req, res) => {
    const startOfDay = new Date(Date.now() + tzOffsetMinutes * 60_000); startOfDay.setUTCHours(0, 0, 0, 0);
    const since = new Date(startOfDay.getTime() - tzOffsetMinutes * 60_000);
    const monthAgo = new Date(Date.now() - 30 * 24 * 3600_000);
    const [today, daily, recent, usageToday, usage30] = await Promise.all([
      store.stats(since), store.daily(7, tzOffsetMinutes), store.listConversations({ limit: 8 }),
      store.usageByModel(since), store.usageByModel(monthAgo),
    ]);
    const s = (label, v) => `<div class="stat"><span class="muted">${label}</span><b>${esc(v)}</b></div>`;
    res.send(layout('Тойм', `${flash(req.query)}
      <h2>Өнөөдөр</h2><div class="grid">
      ${s('Харилцагчийн мессеж', today.user_messages)}${s('Ботын хариулт', today.bot_messages)}${s('Ажилтны хариулт', today.staff_messages)}
      ${s('Идэвхтэй чат', today.active_conversations)}${s('Шинэ лид', today.leads)}${s('Ажилтанд шилжсэн чат', today.human_conversations)}
      ${s('AI дуудлага', today.ai_calls)}${s('AI токен (орох / гарах)', `${today.input_tokens} / ${today.output_tokens}`)}</div>
      <div class="card" style="margin-top:14px"><h3>AI токен, загвараар</h3>${usageTable('Өнөөдөр', usageToday)}${usageTable('Сүүлийн 30 хоног', usage30)}
      <p class="muted">Зардал нь Anthropic-ийн жагсаалтын үнээр тооцсон ойролцоо дүн (USD). Үнэ өөрчлөгдвөл BOT_MODEL_PRICES-ээр засна.</p></div>
      <div class="card"><h3>Сүүлийн 7 хоног</h3><table><tr><th>Өдөр</th><th>Харилцагч</th><th>Бот</th><th>AI дуудлага</th></tr>
      ${daily.map((d) => `<tr><td>${esc(d.day)}</td><td>${d.user_messages}</td><td>${d.bot_messages}</td><td>${d.ai_calls}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Мессеж алга</td></tr>'}</table></div>
      <div class="card"><h3>Сүүлийн чатууд</h3>${convTable(recent)}<p><a href="/admin/conversations">Бүгдийг харах</a></p></div>`));
  }));

  const usageTable = (title, rows) => {
    let total = 0; let unknown = false;
    const body = rows.map((u) => {
      const c = costUsd(u.model, u.input_tokens, u.output_tokens);
      if (c === null) unknown = true; else total += c;
      return `<tr><td>${esc(u.model)}</td><td>${u.calls}</td><td>${u.input_tokens.toLocaleString('en-US')}</td><td>${u.output_tokens.toLocaleString('en-US')}</td><td>${c === null ? '?' : `$${c.toFixed(4)}`}</td></tr>`;
    }).join('');
    return `<h4>${esc(title)}</h4><table><tr><th>Загвар</th><th>Дуудлага</th><th>Орох токен</th><th>Гарах токен</th><th>Зардал</th></tr>
      ${body || '<tr><td colspan="5" class="muted">Хэрэглээ алга</td></tr>'}
      ${rows.length ? `<tr><td><b>Нийт</b></td><td>${rows.reduce((a, u) => a + u.calls, 0)}</td><td></td><td></td><td><b>$${total.toFixed(4)}${unknown ? '+' : ''}</b></td></tr>` : ''}</table>`;
  };

  const convTable = (rows) => `<table><tr><th>Пэйж</th><th>Төлөв</th><th>Сүүлийн мессеж</th><th>Шинэчлэгдсэн</th></tr>
    ${rows.map((c) => `<tr><td>${esc(c.page_name || c.page_id)}</td><td>${statusPill(c)}</td>
      <td><a href="/admin/c/${c.id}">${esc((c.last_message || '').slice(0, 90)) || '(хоосон)'}</a></td><td class="muted">${esc(t(c.updated_at))}</td></tr>`).join('')
      || '<tr><td colspan="4" class="muted">Чат алга</td></tr>'}</table>`;

  // ---------- Conversations ----------
  r.get('/admin/conversations', wrap(async (req, res) => {
    const pages = await listPages();
    const page = pages.find((p) => p.id === req.query.page) ? req.query.page : null;
    const status = ['bot', 'human'].includes(req.query.status) ? req.query.status : null;
    const rows = await store.listConversations({ pageId: page, status, limit: 100 });
    const opt = (v, label, cur) => `<option value="${esc(v)}"${v === (cur || '') ? ' selected' : ''}>${esc(label)}</option>`;
    res.send(layout('Чатууд', `${flash(req.query)}<div class="card"><form class="row" method="get">
      <select name="page" style="width:auto">${opt('', 'Бүх пэйж', page)}${pages.map((p) => opt(p.id, p.name, page)).join('')}</select>
      <select name="status" style="width:auto">${opt('', 'Бүх төлөв', status)}${opt('bot', 'Бот', status)}${opt('human', 'Ажилтан', status)}</select>
      <button class="sec">Шүүх</button></form></div><div class="card">${convTable(rows)}</div>`));
  }));

  r.get('/admin/c/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const c = Number.isInteger(id) ? await store.getConversation(id) : null;
    if (!c) return res.status(404).send(layout('Олдсонгүй', '<p>Чат олдсонгүй.</p>'));
    const [msgs, leads, pages] = await Promise.all([store.recentMessages(id, 200), store.listLeads({ limit: 200 }), listPages()]);
    const pageName = pages.find((p) => p.id === c.page_id)?.name || c.page_id;
    const myLeads = leads.filter((l) => l.page_id === c.page_id && l.psid === c.psid);
    res.send(layout(`Чат #${id}`, `${flash(req.query)}
      <div class="card"><div class="row"><b>${esc(pageName)}</b> ${statusPill(c)} <span class="muted">#${id} · ${esc(c.brand)}</span>
      <span style="margin-left:auto" class="row">
        ${c.status === 'human'
    ? `<form class="inline" method="post" action="/admin/c/${id}/resume"><button>Ботыг үргэлжлүүлэх</button></form>`
    : `<form class="inline" method="post" action="/admin/c/${id}/pause"><button class="sec">Ботыг 24 цаг зогсоох</button></form>`}
      </span></div></div>
      ${myLeads.length ? `<div class="card"><b>Лид</b>${myLeads.map((l) => `<div>${esc(l.name || '')} · ${esc(l.phone || '')} · ${esc(l.company || '')} · ${esc(l.need || '')} <span class="muted">${esc(t(l.created_at))}</span></div>`).join('')}</div>` : ''}
      <div class="card">${msgs.map((m) => `<div class="msg ${esc(m.role)}"><span class="muted">${esc(ROLE[m.role] || m.role)} · ${esc(t(m.created_at))}</span>\n${esc(m.text)}</div>`).join('') || '<p class="muted">Мессеж алга</p>'}</div>
      <div class="card"><form method="post" action="/admin/c/${id}/reply"><p><textarea name="text" rows="3" maxlength="2000" required placeholder="Пэйжийн нэрээр хариу бичих"></textarea></p>
      <button>Илгээх</button> <span class="muted">Илгээсний дараа бот 24 цаг зогсоно. Харилцагч сүүлийн 24 цагт бичсэн байх ёстой.</span></form></div>
      <div class="card"><form method="post" action="/admin/c/${id}/delete" onsubmit="return confirm('Энэ харилцагчийн бүх мессеж, лидийг бүрмөсөн устгах уу? Буцаах боломжгүй.')">
      <button class="danger">Харилцагчийн өгөгдлийг устгах</button> <span class="muted">Зөвхөн харилцагч устгуулахыг хүссэн үед.</span></form></div>`));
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

  // ---------- Leads ----------
  r.get('/admin/leads', wrap(async (req, res) => {
    const brand = ['chipmo', 'entry'].includes(req.query.brand) ? req.query.brand : null;
    const leads = await store.listLeads({ brand, limit: 500 });
    if (req.query.format === 'csv') {
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^[=+\-@]/, "'$&")}"`;
      res.type('text/csv').setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
      return res.send(`\uFEFFdate,brand,name,phone,company,need\n${leads.map((l) => [t(l.created_at), l.brand, l.name, l.phone, l.company, l.need].map(cell).join(',')).join('\n')}\n`);
    }
    return res.send(layout('Лидүүд', `<div class="card row"><a href="/admin/leads">Бүгд</a> · <a href="/admin/leads?brand=chipmo">Chipmo</a> · <a href="/admin/leads?brand=entry">Entry</a>
      <a class="btn" style="margin-left:auto" href="/admin/leads?format=csv${brand ? `&brand=${brand}` : ''}">CSV татах</a></div>
      <div class="card"><table><tr><th>Огноо</th><th>Брэнд</th><th>Нэр</th><th>Утас</th><th>Компани</th><th>Хэрэгцээ</th></tr>
      ${leads.map((l) => `<tr><td class="muted">${esc(t(l.created_at))}</td><td>${esc(l.brand)}</td><td>${esc(l.name)}</td><td>${esc(l.phone)}</td><td>${esc(l.company)}</td><td>${esc(l.need)}</td></tr>`).join('')
        || '<tr><td colspan="6" class="muted">Лид алга</td></tr>'}</table></div>`));
  }));

  // ---------- Pages: webhook apps, thread owners, ice breakers ----------
  r.get('/admin/pages', wrap(async (req, res) => {
    const pages = await listPages();
    const cur = pages.find((p) => p.id === req.query.page) || pages[0];
    if (!cur) return res.send(layout('Пэйжүүд', '<p>Пэйж холбогдоогүй байна.</p>'));
    const [d, threads] = await Promise.all([
      messenger.diagnose(cur.id).catch((e) => ({ error: e.message })),
      messenger.recentThreads(cur.id, 10).catch((e) => ({ error: e.message })),
    ]);
    const ice = (d.messenger_profile?.ice_breakers?.[0]?.call_to_actions || []).map((x) => x.question);
    const owner = (th) => (th.owner_error ? `<span class="muted">${esc(th.owner_error)}</span>`
      : !th.owner_app_id ? 'Пэйжийн inbox' : th.owner_app_id === String(appId) ? '<span class="pill bot">Манай бот</span>' : `<span class="pill human">Өөр апп ${esc(th.owner_app_id)}</span>`);
    res.send(layout('Пэйжүүд', `${flash(req.query)}<div class="card row">${pages.map((p) => `<a href="/admin/pages?page=${esc(p.id)}"${p.id === cur.id ? ' style="font-weight:700"' : ''}>${esc(p.name)}</a>`).join(' · ')}</div>
      <div class="card"><h3>${esc(cur.name)} <span class="muted">${esc(cur.id)}</span></h3>
      <p><b>Webhook-д холбогдсон апп:</b> ${d.error ? esc(d.error) : (d.subscribed_apps || []).map((a) => `${esc(a.name)} <span class="muted">[${esc((a.fields || []).join(', '))}]</span>`).join('; ') || 'алга'}</p>
      <form method="post" action="/admin/pages/${esc(cur.id)}/subscribe"><button class="sec">Ботыг энэ пэйжид холбох</button></form></div>
      <div class="card"><h3>Сүүлийн чатыг хэн барьж байна</h3>${threads.error ? `<p class="muted">${esc(threads.error)}</p>` : `<table><tr><th>Харилцагч</th><th>Шинэчлэгдсэн</th><th>Удирдаж буй</th><th></th></tr>
      ${threads.map((th) => `<tr><td>${esc(th.name || '')}</td><td class="muted">${esc(t(th.updated_time))}</td><td>${owner(th)}</td>
        <td>${th.psid && th.owner_app_id && th.owner_app_id !== String(appId) ? `<form class="inline" method="post" action="/admin/pages/${esc(cur.id)}/take"><input type="hidden" name="psid" value="${esc(th.psid)}"><button class="sec">Бот руу шилжүүлэх</button></form>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Чат алга</td></tr>'}</table>`}</div>
      <div class="card"><h3>Санал болгох асуултууд (ice breakers)</h3><p class="muted">Шинэ чат нээсэн хүнд харагдана. 4 хүртэл, тус бүр 80 тэмдэгт. Хоосон орхивол устна.</p>
      <form method="post" action="/admin/pages/${esc(cur.id)}/ice">${[0, 1, 2, 3].map((i) => `<p><input name="q${i}" maxlength="80" value="${esc(ice[i] || '')}"></p>`).join('')}<button>Хадгалах</button></form></div>`));
  }));

  const pageGuard = async (id) => (await listPages()).find((p) => p.id === id);
  r.post('/admin/pages/:id/ice', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const qs = [0, 1, 2, 3].map((i) => String(req.body[`q${i}`] || '').trim()).filter(Boolean);
    if (qs.some((q) => q.length > 80)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Асуулт 80 тэмдэгтээс хэтэрсэн байна.');
    try { await messenger.setIceBreakers(p.id, qs); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    return back(res, `/admin/pages?page=${p.id}`, 'ok', 'Асуултуудыг хадгаллаа.');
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
    try { await messenger.subscribePage(p.id); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    return back(res, `/admin/pages?page=${p.id}`, 'ok', 'Холболоо.');
  }));

  return r;
}
