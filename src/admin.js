// /admin: server-rendered dashboard to watch and steer the Messenger bot.
// Login with MCP_SECRET or the owner's passkey (src/admin/passkey.js); the session is an HMAC-signed, HttpOnly cookie: 30 days,
// renewed while the device is used, 180 days at most after one login. Deleting
// customer data and changing accounts also need a login from the last 12 hours.
// POST forms are protected by SameSite=Strict cookies plus an Origin/Referer check.
// Look and feel lives in src/admin/ui.js; every value from the database goes through esc().
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import { costUsd } from './bot/pricing.js';
import { replyWindowLeft } from './bot/actions.js';
import { brandForPage } from './bot/brands.js';
import { LEAD_STATUSES, LEAD_STATUS_KEYS, responseStats, minutesLabel, mnt } from './bot/metrics.js';
import { ICE_ANSWER_DRAFTS, getIceAnswers, saveIceAnswers } from './bot/settings.js';
import { BIZPRO_ALL, MAX_ATTACHMENTS, MAX_FILE_BYTES, cleanRefs, checkUpload, bizproUrl } from './bot/attachments.js';
import { esc, fmtTime, ago, icon, layout, bare, flash, empty, kpi, avatar, barChart, legend } from './admin/ui.js';
import { hashPassword, verifyPassword, passwordProblem, createLoginLimiter } from './admin/auth.js';
import { createPasskeys, passkeyScript, loginFormScript, deviceName, lockName } from './admin/passkey.js';
import { AGENTS, AGENT_STATUSES, LOG_DAYS, ACTIVE_PHASE } from './agency/office.js';
import { DRAFT_STATUSES, criticWarns } from './agency/drafts.js';
import { questionRef, isImprove } from './agency/ops.js';
import { ChatError } from './agency/chat.js';
import { buildOffice } from './agency/office-data.js';
import { BoostError, BOOST_STATUSES, usd } from './agency/boosts.js';
import { scene, handsLine } from './admin/office/office-scene.js';

export { barChart } from './admin/ui.js';

const SESSION_HOURS = 30 * 24;
const RENEW_AFTER = 24 * 3600_000; // a device in use gets a new 30 days once a day
const MAX_LOGIN_AGE = 180 * 24 * 3600_000; // after this long a device logs in again, used or not
const MAX_BULK = 20; // posts approved with one press
const FRESH_HOURS = 12; // sensitive changes need a login at most this old
const COOKIE = 'admin_session';
const OWNER_NAME = 'owner'; // the owner's login name, for password managers; an empty name works too
const LATER = 'admin_pklater'; // "not now" to the passkey offer, kept per browser
const ROLE = { user: 'Харилцагч', assistant: 'Бот', staff: 'Ажилтан', system: 'Систем' };
const KIND = { unknown: ['Мэдлэгт алга', 'bot'], handoff: ['Ажилтанд шилжсэн', 'human'], cap: ['AI хязгаар', 'bad'] };
const DAY = 86_400_000;
// A form that arrives without a pressed button changes nothing.
const NO_DECISION = 'Аль товч дарсан нь тодорхойгүй тул юу ч өөрчлөөгүй. «Батлах» эсвэл «Татгалзах» товчийг дарна уу.';
const FB_ICON = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M24 12a12 12 0 1 0-13.9 11.9v-8.4h-3V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z"/></svg>';
const FB_MSG = {
  pending: '<div class="flash ok">Хүсэлт тань эзэмшигчид очлоо. Баталсны дараа Facebook-ээр дахин нэвтэрнэ үү.</div>',
  off: '<div class="flash err">Таны эрх идэвхгүй байна. Эзэмшигчээс асууна уу.</div>',
  cancel: '<div class="flash err">Facebook-ээр нэвтрэхийг цуцаллаа.</div>',
  error: '<div class="flash err">Facebook-ээр нэвтэрч чадсангүй. Дахин оролдоно уу.</div>',
};

const sumCost = (rows) => rows.reduce((a, u) => a + (costUsd(u.model, u.input_tokens, u.output_tokens) || 0), 0);

// The page to open after login: only our own /admin pages, never another site or the login page itself.
export function safeNext(v) {
  const s = String(v || '');
  if (!/^\/admin(?=[/?])/.test(s) || s.length > 300 || /[\\\s\u0000-\u001f]/.test(s)) return '';
  let u;
  try { u = new URL(s, 'http://local.invalid'); } catch { return ''; }
  if (u.host !== 'local.invalid' || !/^\/admin(\/|$)/.test(u.pathname) || /^\/admin\/(login|logout)(\/|$)/.test(u.pathname)) return '';
  return u.pathname + u.search;
}
const loginUrl = (params) => { const p = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString(); return `/admin/login${p ? `?${p}` : ''}`; };
const hoursMinutes = (ms) => { const m = Math.floor(ms / 60_000); return m >= 60 ? `${Math.floor(m / 60)} цаг ${m % 60} мин` : `${Math.max(1, m)} мин`; };

const money = (v, d = 2) => `$${Number(v || 0).toFixed(d)}`;

// The last n local days (YYYY-MM-DD), oldest first.
function lastDays(n, tzMin) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.now() + tzMin * 60_000 - i * DAY).toISOString().slice(0, 10));
  return out;
}

/**
 * deps: { secret, sessionKey, store, messenger, actions, listPages, appId, tzOffsetMinutes, dailyCostUsd,
 *         fbLogin: { appId, graphVersion, exchange(code, redirectUri), me(token) } | null, publicBase }
 */
export function createAdminRouter(deps) {
  const { secret, sessionKey, store, messenger, actions, settings, notify, listPages, agency = null, appId = '', tzOffsetMinutes = 480, dailyCostUsd = 0, fbLogin = null, publicBase = '', appHooks = null, adsLogin = null } = deps;
  const brandOf = deps.brandForPage || brandForPage;
  const r = express.Router();
  const t = (x) => fmtTime(x, tzOffsetMinutes);
  const rel = (x) => ago(x, tzOffsetMinutes);
  const dayStart = (offsetDays = 0) => {
    const d = new Date(Date.now() + tzOffsetMinutes * 60_000); d.setUTCHours(0, 0, 0, 0);
    return new Date(d.getTime() - tzOffsetMinutes * 60_000 - offsetDays * DAY);
  };

  const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) {
      console.error('[admin]', e.message);
      res.status(500).send(layout('Алдаа', `<div class="flash err">${esc(e.message)}</div>`));
    }
  };
  const back = (res, url, kind, msg) => res.redirect(303, `${url}${url.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(msg)}`);

  // The office asks with "Accept: application/json" and stays on the page; a form gets the usual redirect.
  const answer = (req, res, url, kind, msg) => (req.get('accept') === 'application/json' ? res.json({ ok: kind === 'ok', message: msg }) : back(res, url, kind, msg));

  // Session cookie: "<expiry>.<login time>.<user id>.<signature>". Cookies from before the login time was
  // added ("<expiry>.<user id>.<signature>") stay valid. User 0 is the owner who logs in with MCP_SECRET;
  // that signature also covers the secret, so a new MCP_SECRET ends the owner's old sessions.
  const sign = (payload) => crypto.createHmac('sha256', sessionKey).update(`admin:${payload}${payload.endsWith('.0') ? `:${secret}` : ''}`).digest('base64url');
  const makeSession = (uid, loggedInAt = Date.now()) => { const p = `${Math.min(Date.now() + SESSION_HOURS * 3600_000, loggedInAt + MAX_LOGIN_AGE)}.${loggedInAt}.${uid}`; return `${p}.${sign(p)}`; };
  const readSession = (v) => {
    const parts = String(v || '').split('.');
    const sig = parts.pop();
    if (parts.length < 2 || parts.length > 3 || !parts.every((x) => /^\d+$/.test(x))) return null;
    const exp = parts[0]; const uid = parts.at(-1);
    const want = Buffer.from(sign(parts.join('.'))); const got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got) || Number(exp) <= Date.now()) return null;
    return { uid: Number(uid), exp: Number(exp), loggedInAt: parts.length === 3 ? Number(parts[1]) : Number(exp) - SESSION_HOURS * 3600_000 };
  };
  const cookieOf = (req) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const setCookie = (res, value, maxAge) => res.setHeader('Set-Cookie',
    `${COOKIE}=${value}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`);
  const OWNER = { id: 0, name: 'Эзэмшигч', username: '', role: 'owner' };
  const limiter = createLoginLimiter();
  const passkeys = createPasskeys({ store, sessionKey, secret });
  const baseOf = (req) => publicBase || `${req.protocol}://${req.get('host')}`;
  const originOf = (req) => new URL(baseOf(req)).origin;
  const cookieNamed = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  // A page opened from another app or site can arrive without the SameSite=Strict cookie although the browser has it
  // (seen in Safari on iPhone). This opens the same address once more from our own page, where the cookie is sent.
  const heldBack = (req) => req.method === 'GET' && !cookieOf(req) && ['cross-site', 'same-site', 'none'].includes(req.get('sec-fetch-site'));
  const openAgain = (res, url) => res.send(bare('Нээж байна', `<meta http-equiv="refresh" content="0;url=${esc(url)}"><div class="login"><div class="card"><p>Нээж байна. <a href="${esc(url)}">Үргэлжлүүлэх</a></p></div></div>`));
  const log = async (req, action, target = null, detail = null) => {
    try { await store.audit({ userId: req.user?.id ?? null, userName: req.user?.name || '?', action, target: target === null ? null : String(target), detail: detail === null ? null : String(detail).slice(0, 500) }); }
    catch (e) { console.error('[admin] audit failed', e.message); }
  };

  r.use(express.urlencoded({ extended: false, limit: '64kb' }));
  r.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'same-origin'); next(); });

  // Same-origin check for every POST (CSRF defence on top of SameSite=Strict).
  // Behind Railway's proxy the public host may only be in X-Forwarded-Host. "Origin: null" (sent
  // under some referrer policies and privacy settings) says nothing, so the Referer is used then.
  // Login itself needs a password, so it is not blocked when the browser gives no usable origin.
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

  r.get('/admin/login', wrap(async (req, res) => {
    const next = safeNext(req.query.next);
    // Already logged in (a login page left open in a tab, a link opened from another app): go on, don't ask again.
    if (!req.query.again && !req.query.err && !req.query.fb) {
      if (readSession(cookieOf(req))) return res.redirect(303, next || '/admin');
      if (heldBack(req)) return openAgain(res, next || '/admin');
    }
    const hasKeys = (await passkeys.list().catch(() => [])).length > 0;
    const err = { locked: 'Олон удаа буруу оролдлоо. 15 минутын дараа дахин оролдоно уу.', pk: 'Нэвтэрч чадсангүй. Дахин дарах, эсвэл нууц үгээр нэвтэрнэ үү.' }[req.query.err] || 'Нэвтрэх нэр эсвэл нууц үг буруу байна.';
    const hidden = next ? `<input type="hidden" name="next" value="${esc(next)}">` : '';
    return res.send(bare('Нэвтрэх', `<div class="login"><div class="card">
    <div class="brand" style="padding:0 0 18px"><div class="logo">C</div><div><b>Chipmo</b><span>Messenger ботын удирдлага</span></div></div>
    ${req.query.err ? `<div class="flash err">${err}</div>` : ''}
    ${FB_MSG[req.query.fb] || ''}${req.query.again ? '<div class="flash ok">Энэ үйлдлийг хийхийн өмнө аюулгүй байдлын үүднээс дахин нэвтэрнэ үү.</div>' : ''}
    ${hasKeys ? `<div data-passkey-box><form method="post" action="/admin/login/passkey">${hidden}<input type="hidden" name="data">${req.query.again ? '<input type="hidden" name="again" value="1">' : ''}
    <button type="button" data-passkey style="width:100%;justify-content:center">${icon.lock}${esc(lockName(req.get('user-agent'))[1])} нэвтрэх</button><p class="muted" data-passkey-msg role="status" style="margin:8px 0 0;text-align:center"></p></form>
    <div class="muted" style="text-align:center;margin:6px 0 10px;font-size:13px">эсвэл</div></div>` : ''}
    ${fbLogin?.appId ? `<a class="btn fb" href="/admin/login/facebook${next ? `?next=${encodeURIComponent(next)}` : ''}" style="width:100%;justify-content:center;background:#1877f2;color:#fff">${FB_ICON}Facebook-ээр нэвтрэх</a>
    <div class="muted" style="text-align:center;margin:14px 0 10px;font-size:13px">эсвэл нэвтрэх нэр, нууц үгээр</div>` : ''}
    <form method="post" action="/admin/login" class="stack" id="login">${hidden}<input type="hidden" name="pk">
    <label class="field"><span>Нэвтрэх нэр</span><input name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"${hasKeys ? '' : ' autofocus'}><small>Эзэмшигч: ${OWNER_NAME} (хоосон орхиж болно).</small></label>
    <label class="field"><span>Нууц үг</span><input type="password" name="secret" autocomplete="current-password" required></label>
    <button${hasKeys ? ' class="sec"' : ''} style="width:100%;justify-content:center">Нэвтрэх</button></form></div></div>${loginFormScript}${hasKeys ? passkeyScript({ mode: 'get', challenge: passkeys.challenge('login') }) : ''}`));
  }));

  // ---------- Facebook login (public_profile only; separate from the page-connection login) ----------
  // A first login creates a request that the owner approves on the Staff page. The state cookie
  // ties the callback to this browser. Facebook sends the browser back cross-site, and a
  // SameSite=Strict cookie set then is not sent on the redirect that follows, so the callback
  // answers with a page that moves on to /admin itself.
  const FB_STATE = 'admin_fbstate';
  const fbRedirect = (req) => `${baseOf(req)}/admin/login/facebook/callback`;
  r.get('/admin/login/facebook', (req, res) => {
    if (!fbLogin?.appId) return res.redirect(303, '/admin/login');
    const state = crypto.randomBytes(16).toString('hex');
    // The page asked for before login travels with the state, in this browser's cookie only.
    const next = safeNext(req.query.next);
    res.setHeader('Set-Cookie', `${FB_STATE}=${state}${next ? `.${Buffer.from(next).toString('base64url')}` : ''}; Path=/admin/login; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    // A Business-type Meta app refuses a dialog that asks only for public_profile ("This app needs at least
    // one supported permission"), so it also asks for pages_show_list, which the app already uses to connect
    // pages. Only /me (id, name) is ever read. With a Facebook Login for Business configuration, its id wins.
    const qs = new URLSearchParams({ client_id: fbLogin.appId, redirect_uri: fbRedirect(req), state, response_type: 'code' });
    if (fbLogin.configId) qs.set('config_id', fbLogin.configId); else qs.set('scope', 'public_profile,pages_show_list');
    return res.redirect(303, `https://www.facebook.com/${fbLogin.graphVersion || 'v21.0'}/dialog/oauth?${qs}`);
  });
  r.get('/admin/login/facebook/callback', wrap(async (req, res) => {
    const key = req.ip || 'x';
    const [want, nextB64 = ''] = (cookieNamed(req, FB_STATE) || '').split('.');
    const next = safeNext(Buffer.from(nextB64, 'base64url').toString()) || '/admin';
    const got = String(req.query.state || '');
    res.setHeader('Set-Cookie', `${FB_STATE}=; Path=/admin/login; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    if (!fbLogin?.appId) return res.redirect(303, '/admin/login');
    if (limiter.blocked(key)) return res.redirect(303, '/admin/login?err=locked');
    if (req.query.error) return res.redirect(303, '/admin/login?fb=cancel');
    const same = want.length === got.length && want.length > 0 && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
    if (!same || !req.query.code) { limiter.fail(key); return res.redirect(303, '/admin/login?fb=error'); }
    let me;
    try {
      const tok = await fbLogin.exchange(String(req.query.code), fbRedirect(req));
      me = await fbLogin.me(tok.access_token);
    } catch (e) {
      console.error('[admin] facebook login failed:', e.message);
      return res.redirect(303, '/admin/login?fb=error');
    }
    const fbId = String(me?.id || '');
    const name = String(me?.name || 'Facebook хэрэглэгч').trim().slice(0, 60);
    if (!/^\d{1,30}$/.test(fbId)) return res.redirect(303, '/admin/login?fb=error');
    const u = await store.getUserByFb(fbId);
    if (u?.active) {
      limiter.reset(key);
      await store.touchLogin(u.id);
      req.user = u;
      await log(req, 'login', null, 'facebook');
      res.append('Set-Cookie', `${COOKIE}=${makeSession(u.id)}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`);
      return res.send(bare('Нэвтэрч байна', `<meta http-equiv="refresh" content="0;url=${esc(next)}"><div class="login"><div class="card"><p>Нэвтэрлээ. <a href="${esc(next)}">Үргэлжлүүлэх</a></p></div></div>`));
    }
    if (u?.pending) return res.redirect(303, '/admin/login?fb=pending');
    if (u) return res.redirect(303, '/admin/login?fb=off');
    const created = await store.requestFbUser({ fbId, name });
    if (created) {
      await store.audit({ userId: created.id, userName: name, action: 'fb_request', target: null, detail: null }).catch(() => {});
      await notify?.send?.(`🔐 ${name} Facebook-ээр dashboard-д нэвтрэх хүсэлт илгээлээ. Ажилтнууд хуудсанд баталж эсвэл татгалзана уу.`)?.catch?.(() => {});
    }
    return res.redirect(303, '/admin/login?fb=pending');
  }));

  r.post('/admin/login', wrap(async (req, res) => {
    const key = req.ip || 'x';
    const next = safeNext(req.body.next);
    if (limiter.blocked(key)) return res.redirect(303, loginUrl({ err: 'locked', next }));
    const username = String(req.body.username || '').trim();
    const password = String(req.body.secret || '');
    let user = null;
    if (!username || username.toLowerCase() === OWNER_NAME) {
      const ok = secret && crypto.timingSafeEqual(crypto.createHash('sha256').update(password).digest(), crypto.createHash('sha256').update(String(secret)).digest());
      if (ok) user = OWNER;
    }
    if (!user && username) {
      const u = await store.getUserForLogin(username);
      if (u?.active && u.password_hash && verifyPassword(password, u.password_hash)) { user = u; await store.touchLogin(u.id); }
    }
    if (!user) { limiter.fail(key); return res.redirect(303, loginUrl({ err: '1', next })); }
    limiter.reset(key);
    req.user = user;
    await log(req, 'login');
    setCookie(res, makeSession(user.id), SESSION_HOURS * 3600);
    // The password was typed on a device with Face ID or similar and no passkey from such a device yet: offer it once.
    if (user === OWNER && req.body.pk === '1' && !cookieNamed(req, LATER)) {
      const device = deviceName(req.get('user-agent'));
      if (!(await passkeys.list().catch(() => [{ device }])).some((k) => k.device === device)) return res.redirect(303, `/admin/passkey?${new URLSearchParams({ offer: '1', next: next || '/admin' })}`);
    }
    return res.redirect(303, next || '/admin');
  }));

  r.post('/admin/login/passkey', wrap(async (req, res) => {
    const key = req.ip || 'x';
    const next = safeNext(req.body.next); const again = req.body.again ? '1' : '';
    if (limiter.blocked(key)) return res.redirect(303, loginUrl({ err: 'locked', next, again }));
    const hit = await passkeys.verify(req.body.data, { origin: originOf(req) });
    if (!hit) { limiter.fail(key); return res.redirect(303, loginUrl({ err: 'pk', next, again })); }
    limiter.reset(key);
    req.user = OWNER;
    await log(req, 'login', null, `passkey, ${hit.device}`);
    setCookie(res, makeSession(OWNER.id), SESSION_HOURS * 3600);
    return res.redirect(303, next || '/admin');
  }));

  // Every other /admin page needs a session of an active account.
  // Where to come back to after login: the page itself, or the page a form was sent from.
  const pageOf = (req) => {
    if (req.method === 'GET') return req.originalUrl;
    try { const u = new URL(req.get('referer')); return u.pathname + u.search; } catch { return ''; }
  };
  r.use('/admin', async (req, res, go) => {
    const session = readSession(cookieOf(req));
    const next = safeNext(pageOf(req));
    if (!session) {
      if (next && heldBack(req)) return openAgain(res, next);
      return res.redirect(303, loginUrl({ next }));
    }
    const { uid } = session;
    if (uid === 0) req.user = OWNER;
    else {
      const u = await store.getUser(uid).catch(() => null);
      if (!u || !u.active) { setCookie(res, '', 0); return res.redirect(303, '/admin/login'); }
      req.user = u;
    }
    // Remember a device that is in use: once a day it gets a new 30 days.
    if (session.exp - Date.now() < SESSION_HOURS * 3600_000 - RENEW_AFTER && session.loggedInAt + MAX_LOGIN_AGE > session.exp) {
      const v = makeSession(uid, session.loggedInAt);
      setCookie(res, v, Math.floor((Number(v.split('.')[0]) - Date.now()) / 1000));
    }
    res.locals.user = req.user;
    res.locals.fresh = Date.now() - session.loggedInAt < FRESH_HOURS * 3600_000;
    return go();
  });

  // Owner-only areas: settings, pages, accounts, the audit log, deleting customer data.
  const ownerOnly = (req, res, next) => (req.user?.role === 'owner' ? next()
    : res.status(403).send(layout('Эрх хүрэлцэхгүй', `<div class="card">${empty(icon.help, 'Энэ хэсэг зөвхөн эзэмшигчид', 'Эрх хэрэгтэй бол эзэмшигчээс асууна уу.')}</div>`, { user: req.user })));
  for (const path of ['/admin/approvals', '/admin/boosts', '/admin/office/boosts', '/admin/auto', '/admin/pages', '/admin/users', '/admin/audit', '/admin/notify', '/admin/files']) r.use(path, ownerOnly);
  r.use('/admin/c/:id/delete', ownerOnly);
  // A phone stays logged in for a month, so these also need a recent login.
  const freshLogin = (req, res, next) => (req.method !== 'POST' || res.locals.fresh ? next()
    : res.redirect(303, loginUrl({ again: '1', next: safeNext(pageOf(req)) })));
  r.use('/admin/c/:id/delete', freshLogin);
  r.use('/admin/users', freshLogin);
  r.use('/admin/boosts', freshLogin); // spending limits and the connection to the ad account
  for (const path of ['/admin/passkey/add', '/admin/passkey/remove']) r.use(path, freshLogin); // a new way in

  r.post('/admin/logout', async (req, res) => { await log(req, 'logout'); setCookie(res, '', 0); res.redirect(303, '/admin/login'); });

  // Sidebar counters: chats waiting for staff and open questions.
  const badges = async () => {
    const [today, open] = await Promise.all([store.stats(dayStart()), store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 100 })]);
    const drafts = agency ? await agency.drafts.countPending().catch(() => 0) : 0;
    return { chats: today.human_conversations || '', questions: open.length ? (open.length >= 100 ? '99+' : open.length) : '', approvals: drafts || '' };
  };
  const page = async (res, title, body, opts = {}) => res.send(layout(title, body, { ...opts, user: res.locals.user, badges: await badges() }));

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
      const [msgs, leads, lastAt] = await Promise.all([store.recentMessages(selId, 200), store.listLeads({ limit: 200 }), store.lastUserMessageAt(selId)]);
      // Opened from a question: show it on top and mark the message it came from.
      const asked = /^\d{1,9}$/.test(String(req.query.q || '')) ? await store.getEvent(Number(req.query.q)) : null;
      const q = asked?.conversation_id === selId ? asked : null;
      const hit = q ? msgs.findLast((m) => m.role === 'user' && new Date(m.created_at) <= new Date(new Date(q.created_at).getTime() + 5000)) : null;
      const pageName = pages.find((p) => p.id === c.page_id)?.name || c.page_id;
      const myLeads = leads.filter((l) => l.page_id === c.page_id && l.psid === c.psid);
      title = custName(c);
      // Messenger takes a reply only within 24 hours of the customer's last message: say so before anyone types.
      const left = replyWindowLeft(lastAt);
      const phone = myLeads.find((l) => l.phone)?.phone;
      const composer = left ? `<div class="window${left < 3 * 3600_000 ? ' soon' : ''}">Хариулах хугацаа: ${esc(hoursMinutes(left))} үлдлээ</div>
        <form class="composer" method="post" action="/admin/c/${selId}/reply"><textarea name="text" rows="1" maxlength="2000" required placeholder="Пэйжийн нэрээр хариу бичих…" title="⌘/Ctrl + Enter дарж илгээнэ"></textarea><button aria-label="Илгээх">${icon.send}<span class="hide-m">Илгээх</span></button></form>`
        : `<div class="window closed"><b>Хариулах хугацаа дууссан.</b> Харилцагч сүүлийн 24 цагт бичээгүй тул Messenger хариу илгээхийг зөвшөөрөхгүй. Дахин бичмэгц энд хариулж болно.${phone ? ` Утас: <a href="tel:${esc(String(phone).replace(/[^\d+]/g, ''))}">${esc(phone)}</a>` : ''}</div>`;
      convPane = `<div class="card convpane">
        <div class="convhead"><a class="iconbtn only-m" href="${q ? `/admin/questions${q.resolved_at ? '?resolved=1' : ''}` : `/admin/conversations${qsOf()}`}" aria-label="Буцах">${icon.back}</a>${avatar(c.psid || c.id, String(c.id).slice(-2))}
          <div class="who"><b>${esc(custName(c))}</b> ${shortPill(c)}<div class="muted">${esc(pageName)}${c.status === 'human' && c.paused_until ? ` · бот ${esc(t(c.paused_until).slice(11))} хүртэл зогссон` : ''}</div></div>
          <div class="act">${c.status === 'human'
    ? `<form class="inline" method="post" action="/admin/c/${selId}/resume"><button><span class="hide-m">Ботыг үргэлжлүүлэх</span><span class="only-m">Бот асаах</span></button></form>`
    : `<form class="inline" method="post" action="/admin/c/${selId}/pause"><button class="sec"><span class="hide-m">Ботыг 24 цаг зогсоох</span><span class="only-m">Бот зогсоох</span></button></form>`}</div></div>
        ${myLeads.length ? `<div class="leadbar"><b>Лид:</b> ${myLeads.map((l) => `${esc(l.name || '-')} · ${esc(l.phone || '-')} · ${esc(l.company || '-')} · ${esc(l.need || '')} <span class="muted">${esc(t(l.created_at))}</span>`).join('<br>')}</div>` : ''}
        ${q ? `<div class="qbar"><div><span class="muted">${esc(KIND[q.kind]?.[0] || 'Асуулт')}${q.resolved_at ? ', шийдсэн' : ''}</span><b>${esc((q.question || '').slice(0, 300))}</b></div>${markForm(q)}</div>` : ''}
        <div class="msgs">${msgs.map((m) => `<div class="msg ${esc(m.role)}${m === hit ? ' hit' : ''}"><span class="meta">${esc(ROLE[m.role] || m.role)}${m.author ? ` · ${esc(m.author)}` : ''} · ${esc(t(m.created_at))}</span>${esc(m.text)}</div>`).join('') || empty(icon.chat, 'Мессеж алга')}</div>
        ${composer}
        <details class="danger"><summary>${left ? 'Илгээсний дараа бот 24 цаг зогсоно. · ' : ''}Бусад үйлдэл</summary>
          ${req.user?.role !== 'owner' ? '<span>Харилцагчийн өгөгдлийг зөвхөн эзэмшигч устгана.</span>' : `<form method="post" action="/admin/c/${selId}/delete" onsubmit="return confirm('Энэ харилцагчийн бүх мессеж, лидийг бүрмөсөн устгах уу? Буцаах боломжгүй.')" class="row" style="margin-top:6px">
          <button class="danger">Харилцагчийн өгөгдлийг устгах</button><span>Зөвхөн харилцагч устгуулахыг хүссэн үед.</span></form>`}</details></div>`;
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
    await log(req, 'pause', `chat ${Number(req.params.id)}`);
    back(res, `/admin/c/${Number(req.params.id)}`, 'ok', `Бот ${t(until)} хүртэл зогслоо.`);
  }));
  r.post('/admin/c/:id/resume', wrap(async (req, res) => {
    await actions.resume(Number(req.params.id));
    await log(req, 'resume', `chat ${Number(req.params.id)}`);
    back(res, `/admin/c/${Number(req.params.id)}`, 'ok', 'Бот дахин хариулна.');
  }));
  r.post('/admin/c/:id/reply', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const text = String(req.body.text || '').trim().slice(0, 2000);
    if (!text) return back(res, `/admin/c/${id}`, 'err', 'Хоосон мессеж илгээх боломжгүй.');
    try { await actions.replyManual(id, text, { author: req.user.name }); } catch (e) { return back(res, `/admin/c/${id}`, 'err', e.message); }
    await log(req, 'reply', `chat ${id}`, text);
    return back(res, `/admin/c/${id}`, 'ok', 'Илгээлээ. Бот 24 цаг зогсоно.');
  }));
  r.post('/admin/c/:id/delete', wrap(async (req, res) => {
    const out = await store.deleteUserData(Number(req.params.id));
    if (!out) return back(res, '/admin/conversations', 'err', 'Чат олдсонгүй.');
    await log(req, 'delete_customer_data', `chat ${Number(req.params.id)}`, `${out.messages} messages, ${out.leads} leads`);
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
      <div class="card">${leads.length ? `<div class="tbl rows"><table><tr><th>Огноо</th><th>Харилцагч</th><th>Хэрэгцээ</th><th style="min-width:min(560px,60vw)">Төлөв, дүн, тэмдэглэл</th></tr>${leads.map(row).join('')}</table></div>`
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
    if (ok) await log(req, 'lead', `lead ${id}`, `${status}${raw ? ` ${raw}₮` : ''}`);
    return back(res, '/admin/leads', ok ? 'ok' : 'err', ok ? `Лид #${id}: ${STATUS_LABEL[status]}.` : 'Лид олдсонгүй.');
  }));

  // ---------- Questions the bot could not answer ----------
  // A question opens its chat at the moment it was asked. Marking it resolved can be undone.
  const markForm = (e, label = true) => `<form class="inline" method="post" action="/admin/questions/${e.id}/${e.resolved_at ? 'reopen' : 'resolve'}"><button class="sec">${e.resolved_at ? '' : icon.check}<span${label ? '' : ' class="hide-m"'}>${e.resolved_at ? 'Шийдээгүй болгох' : 'Шийдсэн'}</span></button></form>`;
  const questionsTable = (rows, withMark) => `<div class="qs">${rows.map((e) => {
    const inner = `<span class="row"><span class="pill ${KIND[e.kind]?.[1] || 'plain'}">${esc(KIND[e.kind]?.[0] || e.kind)}</span><span class="muted">${esc(rel(e.created_at))}${e.page_name ? ` · ${esc(e.page_name)}` : ''}</span></span>
      <b>${esc((e.question || 'Асуулт бичигдээгүй').slice(0, 300))}</b>${e.detail ? `<span class="muted">${esc(e.detail.slice(0, 300))}</span>` : ''}`;
    return `<div class="q">${e.conversation_id ? `<a href="/admin/c/${e.conversation_id}?q=${e.id}">${inner}<span class="go">Чатыг унших ›</span></a>` : `<div>${inner}<span class="muted">Чат нь устсан</span></div>`}${withMark ? markForm(e) : ''}</div>`;
  }).join('')}</div>`;

  r.get('/admin/questions', wrap(async (req, res) => {
    const resolved = req.query.resolved === '1';
    const rows = await store.listEvents({ kinds: ['unknown', 'handoff', 'cap'], resolved, limit: 200 });
    const undo = /^\d{1,9}$/.test(String(req.query.undo || '')) ? `<form class="undo" method="post" action="/admin/questions/${Number(req.query.undo)}/reopen"><button class="sec">Буцаах</button></form>` : '';
    await page(res, 'Асуултууд', `${undo ? `<div class="flashrow">${flash(req.query)}${undo}</div>` : flash(req.query)}<div class="stack">
      <div class="chips"><a class="chip${resolved ? '' : ' on'}" href="/admin/questions">Шийдээгүй</a><a class="chip${resolved ? ' on' : ''}" href="/admin/questions?resolved=1">Шийдсэн</a></div>
      <div class="card">${rows.length ? questionsTable(rows, true) : empty(icon.check, resolved ? 'Шийдсэн асуулт алга' : 'Шийдэгдээгүй асуулт алга')}</div>
      <p class="muted">Асуулт дээр дарж чатыг нь уншина. Шийдсэн асуултыг Мэдлэгийн сангийн агент дахин авч үзэхгүй, түүний ноорог санал нь ч хаагдана.</p></div>`,
    { active: 'questions', sub: 'Бот мэдээгүй, ажилтанд шилжүүлсэн асуултууд' });
  }));

  r.post('/admin/questions/:id/resolve', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    const ok = await store.resolveEvent(id);
    if (ok) {
      await log(req, 'resolve_question', `question ${id}`);
      await closeProposal(req, id).catch((e) => console.error('[admin] proposal not closed:', e.message));
    }
    return back(res, `/admin/questions${ok ? `?undo=${id}` : ''}`, ok ? 'ok' : 'err', ok ? 'Шийдсэн гэж тэмдэглэлээ.' : 'Энэ асуулт аль хэдийн шийдэгдсэн байна.');
  }));
  r.post('/admin/questions/:id/reopen', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    const ok = await store.reopenEvent(id);
    if (ok) await log(req, 'reopen_question', `question ${id}`);
    return back(res, '/admin/questions', ok ? 'ok' : 'err', ok ? 'Шийдээгүй болголоо.' : 'Энэ асуулт шийдээгүй хэвээр байна.');
  }));
  // The knowledge agent drafts one proposal per question wording. When nobody waits on that wording any more,
  // its open draft is closed too; a reopened question gets a new draft on the agent's next run.
  async function closeProposal(req, id) {
    if (!agency?.ops) return;
    const e = await store.getEvent(id);
    const ref = questionRef(e?.brand, e?.question || e?.detail);
    const open = await store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 500 });
    if (open.some((x) => questionRef(x.brand, x.question || x.detail) === ref)) return;
    for (const p of await agency.ops.listSuggestions({ agent: 'kb', status: 'pending', limit: 100 })) {
      if (p.ref === ref) await agency.ops.decide(p.id, { status: 'dismissed', by: req.user?.name || '?' });
    }
  }


  // ---------- Attachments: the 11 built-in price images plus files uploaded here (kept in Postgres) ----------
  const fileLib = async () => (store.listFiles ? store.listFiles() : []);
  const refInfo = (ref, files) => {
    const [k, id] = ref.split(':');
    if (k === 'bizpro') return { ref, name: `Үнийн санал ${id}`, thumb: bizproUrl(Number(id)) };
    const f = files.get(ref);
    return f ? { ref, name: f.name, thumb: f.kind === 'image' ? `/admin/files/${f.id}` : '' } : null;
  };
  // Keeps built-in refs and refs to files that still exist.
  const existingRefs = async (list) => {
    const ids = new Set((await fileLib()).map((f) => `file:${f.id}`));
    return cleanRefs(list).filter((x) => x.startsWith('bizpro:') || ids.has(x));
  };
  const attItem = (field, it) => `<li class="att-item"><input type="hidden" name="${field}" value="${esc(it.ref)}">${it.thumb ? `<img loading="lazy" src="${esc(it.thumb)}" alt="">` : '<span class="att-pdf">PDF</span>'}<span class="att-nm" title="${esc(it.name)}">${esc(it.name)}</span>
    <span class="att-btns"><button type="button" class="sec ib" data-act="up" aria-label="Өмнө нь">←</button><button type="button" class="sec ib" data-act="down" aria-label="Дараа нь">→</button><button type="button" class="sec ib" data-act="rm" aria-label="Хасах">✕</button></span></li>`;
  /** An ordered attachment list the owner can add to, upload to, reorder and trim. Posts `field` (repeated). */
  const attEditor = (field, refs, lib) => {
    const files = new Map(lib.map((f) => [`file:${f.id}`, f]));
    const items = (refs || []).map((x) => refInfo(x, files)).filter(Boolean);
    const opt = (it) => `<option value="${esc(it.ref)}" data-name="${esc(it.name)}" data-thumb="${esc(it.thumb)}">${esc(it.name)}</option>`;
    return `<div class="att" data-field="${field}" data-max="${MAX_ATTACHMENTS}">
      <ol class="att-list">${items.map((it) => attItem(field, it)).join('')}</ol>
      <p class="att-empty muted"${items.length ? ' hidden' : ''}>Хавсралтгүй.</p>
      <div class="att-add"><select data-pick aria-label="Хавсралт нэмэх"><option value="">+ Хавсралт нэмэх…</option><option value="*bizpro">Үнийн саналын 11 зураг бүгд</option>
        <optgroup label="Үнийн саналын зургууд">${BIZPRO_ALL.map((x) => opt(refInfo(x, files))).join('')}</optgroup>
        <optgroup label="Оруулсан файлууд" data-files>${lib.map((f) => opt(refInfo(`file:${f.id}`, files))).join('')}</optgroup></select>
        <label class="btn sec">Файл оруулах<input type="file" accept="image/png,image/jpeg,image/gif,application/pdf" data-upload hidden></label>
        <span class="att-msg muted" role="status"></span></div></div>`;
  };

  // Upload: raw bytes, name in X-File-Name. The type is read from the bytes, not from the browser.
  r.post('/admin/files', express.raw({ type: () => true, limit: MAX_FILE_BYTES + 1024 * 1024 }), wrap(async (req, res) => {
    let name = '';
    try { name = decodeURIComponent(String(req.get('x-file-name') || '')); } catch { name = ''; }
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const c = checkUpload(bytes, name);
    if (c.error) return res.status(400).json({ error: c.error });
    const saved = await store.addFile({ ...c, data: bytes, createdBy: req.user?.name || null });
    await log(req, 'file_upload', c.name, `${c.mime}, ${Math.round(c.size / 1024)} KB`);
    return res.json({ id: saved.id, name: c.name, kind: c.kind, existed: !!saved.existed });
  }));
  r.get('/admin/files/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const f = Number.isInteger(id) && id > 0 ? await store.getFile(id) : null;
    if (!f) return res.status(404).end();
    res.setHeader('Content-Type', f.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(Buffer.from(f.data));
  }));
  r.post('/admin/files/:id/delete', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    const ok = await store.deleteFile(id);
    if (ok) await log(req, 'file_delete', `file ${id}`);
    return back(res, '/admin/auto', ok ? 'ok' : 'err', ok ? 'Файлыг устгалаа. Хариултуудаас автоматаар хасагдана.' : 'Файл олдсонгүй.');
  }));
  const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const libraryCard = (lib) => `<div class="card stack" style="margin-top:16px"><h3>Файлын сан <span class="muted">${lib.length}</span></h3>
    <p class="muted" style="margin:0">Оруулсан зураг, PDF. PNG, JPG, GIF эсвэл PDF, ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB хүртэл. Хариулт бүрт "Файл оруулах"-аар нэмнэ.</p>
    ${lib.length ? `<div class="tbl rows"><table><tr><th>Файл</th><th>Хэмжээ</th><th>Оруулсан</th><th></th></tr>${lib.map((f) => `<tr>
      <td><a href="/admin/files/${f.id}" target="_blank" rel="noopener">${esc(f.name)}</a></td><td class="muted">${esc(kb(f.size))}</td>
      <td class="muted">${esc(f.created_by || '')} · ${esc(rel(f.created_at))}</td>
      <td><form class="inline" method="post" action="/admin/files/${f.id}/delete"><button class="sec">Устгах</button></form></td></tr>`).join('')}</table></div>` : ''}</div>`;

  // ---------- Автомат хариулт: attachments on first contact, private replies to comments ----------
  r.get('/admin/auto', wrap(async (req, res) => {
    const cfg = await settings.autoReply();
    const pages = (await listPages()).filter((p) => brandOf(p.id)?.priceOffer);
    const feedState = await Promise.all(pages.map(async (p) => {
      const d = await messenger.diagnose(p.id).catch((e) => ({ error: e.message }));
      const ours = (d.subscribed_apps || []).find((a) => a.name === 'pages-mcp' || String(a.id || '') === String(appId));
      return { p, ok: !!ours?.fields?.includes('feed'), error: d.error || d.subscribed_apps_error };
    }));
    const lib = await fileLib();
    // The app's side of the comment webhook (Meta app → Webhooks → Page → feed).
    const app = appHooks ? await appHooks.list().then((subs) => subs.find((s) => s.object === 'page') || { fields: [] }).catch((e) => ({ error: e.message })) : null;
    const appLine = !app ? '' : app.error ? `<div class="muted">Meta апп: ${esc(app.error)}</div>`
      : `<div class="row" style="gap:8px;flex-wrap:wrap"><span class="muted">Meta апп (Page webhook):</span> ${app.fields.includes('feed') ? '<span class="pill good">коммент (feed) холбогдсон</span>' : '<span class="pill bad">коммент (feed) холбогдоогүй</span>'}
         <span class="muted">${esc(app.fields.join(', ') || 'талбар алга')}</span>
         ${app.fields.includes('feed') ? '' : '<button class="sec" form="appfeed">Meta аппад холбох</button>'}</div>`;
    await page(res, 'Автомат хариулт', `${flash(req.query)}<form method="post" action="/admin/auto" class="stack">
      <div class="card stack"><h3>Шинэ чат</h3>
        <label class="switch"><input type="checkbox" name="firstMessage"${cfg.firstMessage ? ' checked' : ''}><div><b>Анхны мессежид хавсралтуудыг явуулах</b>
          <span>Chipmo пэйжид анх бичсэн хүн, story-д хариулсан, Click-to-Messenger зар эсвэл "Мессеж илгээх" товч дарсан хүн бүрд ботын хариултын дараа очно.</span></div></label>
        <label class="field" style="max-width:260px"><span>Нэг хүнд хэдэн хоногт нэг удаа</span><input type="number" name="frequencyDays" min="1" max="90" value="${esc(cfg.frequencyDays)}"><small>1-90 хоног</small></label>
        <div class="field"><span>Хавсралтууд <span class="muted">(энэ дарааллаар очно, ${MAX_ATTACHMENTS} хүртэл)</span></span>${attEditor('att_first', cfg.attachments, lib)}
          <small>Бот "үнийн санал" гэж асуухад ч эдгээр нь очно.</small></div></div>
      <div class="card stack"><h3>Пост, reel-ийн коммент</h3>
        <label class="switch"><input type="checkbox" name="comments"${cfg.comments ? ' checked' : ''}><div><b>Коммент бичсэн хүнд Messenger-ээр хариулах</b>
          <span>Boost-тэй, boost-гүй бүх пост, reel. Нэг хүнд ${esc(cfg.frequencyDays)} хоногт нэг л удаа (бүх пост, reel нийлээд; хугацааг дээрх "Шинэ чат" хэсэгт тохируулна). Хүн товчийг дарж хариулахад доорх хавсралтууд очно.</span></div></label>
        <label class="field"><span>Түлхүүр үгс</span><textarea name="keywords" rows="2" placeholder="үнэ, мэдээлэл, demo">${esc(cfg.keywords.join(', '))}</textarea><small>Таслалаар тусгаарлана. Хоосон бол бүх комментод хариулна.</small></label>
        <label class="field"><span>Messenger-ээр очих мессеж</span><textarea name="commentText" rows="3" maxlength="600">${esc(cfg.commentText)}</textarea></label>
        <label class="field" style="max-width:320px"><span>Товчны бичиг</span><input name="commentButton" maxlength="20" value="${esc(cfg.commentButton)}"><small>20 тэмдэгт хүртэл</small></label>
        <div class="field"><span>Товч дарахад очих хавсралтууд</span>${attEditor('att_comment', cfg.commentAttachments, lib)}</div>
        <div class="note"><b>Анхаар:</b> Business Suite-ийн "Comment to message" автомат хариу (мэдээлэл, DEMO, +, 1) асаалттай бол тэр түлхүүр үгтэй комментод хүн хоёр мессеж авна. Аль нэгийг нь унтраана уу.</div>
        <div class="muted">${feedState.map((f) => `${esc(f.p.name)}: ${f.error ? esc(f.error) : f.ok ? '<span class="pill good">коммент холбогдсон</span>' : '<span class="pill human">коммент холбогдоогүй, хадгалахад холбоно</span>'}`).join(' · ') || 'Chipmo пэйж холбогдоогүй'}</div>
        ${appLine}</div>
      <div class="row"><button>${icon.check}<span>Хадгалах</span></button></div></form>
      <form id="appfeed" method="post" action="/admin/auto/app-feed" hidden></form>
      ${libraryCard(lib)}
      ${notifyCard(await (notify?.diagnose?.() ?? Promise.resolve({ configured: false })), notify?.lastResult?.())}`,
    { active: 'auto', sub: 'Хавсралтууд (зураг, PDF), коммент дээрх Messenger хариулт, Telegram мэдэгдэл' });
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
    await log(req, 'telegram_test', null, ok ? 'ok' : notify.lastResult?.()?.error);
    return back(res, '/admin/auto', ok ? 'ok' : 'err', ok ? 'Тест мессеж групп руу явлаа.' : `Илгээж чадсангүй: ${notify.lastResult?.()?.error || 'тохиргоог шалгана уу'}`);
  }));

  r.post('/admin/auto', wrap(async (req, res) => {
    const b = req.body;
    const v = await settings.saveAutoReply({
      firstMessage: b.firstMessage === 'on', comments: b.comments === 'on',
      attachments: await existingRefs(b.att_first), commentAttachments: await existingRefs(b.att_comment),
      frequencyDays: b.frequencyDays, keywords: b.keywords, commentText: b.commentText, commentButton: b.commentButton,
    });
    await log(req, 'auto_reply_settings', null, `first=${v.firstMessage} comments=${v.comments} attachments=${v.attachments.join(',')} comment=${v.commentAttachments.join(',')} days=${v.frequencyDays}`);
    let msg = 'Хадгаллаа.';
    if (v.comments) {
      // Comments arrive through the Page "feed" webhook: subscribe the price-offer pages to it.
      const pages = (await listPages()).filter((p) => brandOf(p.id)?.priceOffer);
      const failed = [];
      for (const p of pages) { try { await messenger.subscribePage(p.id, { feed: true }); } catch (e) { failed.push(`${p.name}: ${e.message}`); } }
      if (failed.length) return back(res, '/admin/auto', 'err', `Хадгаллаа, гэхдээ коммент холбож чадсангүй: ${failed.join('; ')}`);
      msg = 'Хадгаллаа. Chipmo пэйжүүдийг коммент хүлээн авахаар холболоо.';
      const r2 = await ensureAppFeed(req);
      if (r2.error) return back(res, '/admin/auto', 'err', `Хадгаллаа, пэйжүүдийг холболоо, гэхдээ Meta аппад коммент (feed) холбож чадсангүй: ${r2.error}`);
      if (r2.added) msg += ' Meta аппад коммент (feed)-ийг нэмлээ.';
    }
    return back(res, '/admin/auto', 'ok', msg);
  }));

  // Adds "feed" to the app's Page webhook fields when it is missing (keeps the existing fields and callback).
  const ensureAppFeed = async (req) => {
    if (!appHooks) return {};
    try {
      const cur = (await appHooks.list()).find((s) => s.object === 'page');
      if (cur?.fields?.includes('feed')) return {};
      const out = await appHooks.addFeed(`${baseOf(req)}/webhooks/messenger`);
      await log(req, 'app_feed_subscribe', null, out.fields.join(','));
      return { added: true };
    } catch (e) {
      console.error('[admin] app feed subscribe failed:', e.message);
      return { error: e.message };
    }
  };
  r.post('/admin/auto/app-feed', wrap(async (req, res) => {
    if (!appHooks) return back(res, '/admin/auto', 'err', 'FB_APP_ID, FB_APP_SECRET эсвэл MESSENGER_VERIFY_TOKEN тохируулаагүй байна.');
    const r2 = await ensureAppFeed(req);
    if (r2.error) return back(res, '/admin/auto', 'err', `Meta аппад холбож чадсангүй: ${r2.error}`);
    return back(res, '/admin/auto', 'ok', r2.added ? 'Meta аппад коммент (feed)-ийг холболоо. Шинэ коммент бичиж шалгаарай.' : 'Аль хэдийн холбогдсон байна.');
  }));


  // ---------- Accounts (owner only) ----------
  const ROLE_LABEL = { owner: 'Эзэмшигч', staff: 'Ажилтан' };
  r.get('/admin/users', wrap(async (req, res) => {
    const all = await store.listUsers();
    const waiting = all.filter((u) => u.pending);
    const users = all.filter((u) => !u.pending);
    const ident = (u) => (u.fb_id ? 'Facebook' : esc(u.username));
    const ask = (u) => `<tr><td><b>${esc(u.name)}</b><div class="muted">Facebook · ${esc(rel(u.created_at))}</div></td>
      <td><form method="post" action="/admin/users/${u.id}/decide" class="row" style="gap:8px;flex-wrap:wrap">
        <select name="role" aria-label="Эрх" style="width:auto">${Object.entries(ROLE_LABEL).map(([k, l]) => `<option value="${k}"${k === 'staff' ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <button name="decision" value="approve">Батлах</button>
        <button name="decision" value="reject" class="sec">Татгалзах</button></form></td></tr>`;
    const askCard = waiting.length ? `<div class="card"><h3>Нэвтрэх хүсэлт <span class="pill human">${waiting.length}</span></h3>
      <p class="muted">Facebook-ээр нэвтэрч хүсэлт илгээсэн хүмүүс. Таньдаг хүн бол эрхийг нь сонгоод батална.</p>
      <div class="tbl rows"><table><tr><th>Нэр</th><th>Шийдвэр</th></tr>${waiting.map(ask).join('')}</table></div></div>` : '';
    const row = (u) => `<tr><td><b>${esc(u.name)}</b><div class="muted">${ident(u)}</div></td>
      <td><span class="pill ${u.role === 'owner' ? 'human' : 'plain'}">${esc(ROLE_LABEL[u.role] || u.role)}</span> ${u.active ? '' : '<span class="pill bad">Идэвхгүй</span>'}</td>
      <td class="muted">${u.last_login_at ? esc(rel(u.last_login_at)) : 'нэвтрээгүй'}</td>
      <td><form method="post" action="/admin/users/${u.id}" class="leadform" style="grid-template-columns:130px minmax(140px,1fr) auto auto">
        <select name="role" aria-label="Эрх">${Object.entries(ROLE_LABEL).map(([k, l]) => `<option value="${k}"${k === u.role ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <input type="password" name="password" autocomplete="new-password" placeholder="Шинэ нууц үг (заавал биш)" aria-label="Шинэ нууц үг">
        <label class="row muted" style="gap:6px;white-space:nowrap"><input type="checkbox" name="active" style="width:auto"${u.active ? ' checked' : ''}>Идэвхтэй</label>
        <button class="sec">Хадгалах</button></form></td></tr>`;
    const again = res.locals.fresh ? '' : `<div class="note">Ажилтны эрх өөрчлөхөд дахин нэвтэрсэн байх шаардлагатай. <a href="${loginUrl({ again: '1', next: '/admin/users' })}">Дахин нэвтрэх</a></div>`;
    await page(res, 'Ажилтнууд', `${flash(req.query)}<div class="stack">${again}${askCard}
      <div class="card"><h3>Ажилтан нэмэх</h3><form method="post" action="/admin/users" class="leadform" style="grid-template-columns:repeat(4,minmax(120px,1fr)) auto">
        <input name="name" required maxlength="60" placeholder="Нэр (Сүхбат)" aria-label="Нэр">
        <input name="username" required maxlength="40" pattern="[a-zA-Z0-9._\-]{3,40}" autocapitalize="none" placeholder="Нэвтрэх нэр (sukhbat)" aria-label="Нэвтрэх нэр">
        <input type="password" name="password" required minlength="10" autocomplete="new-password" placeholder="Нууц үг, 10+ тэмдэгт" aria-label="Нууц үг">
        <select name="role" aria-label="Эрх"><option value="staff">Ажилтан</option><option value="owner">Эзэмшигч</option></select>
        <button>Нэмэх</button></form>
        <p class="muted" style="margin-bottom:0">Ажилтан: чат харах, хариулах, ботыг зогсоох, лид, асуулт. Эзэмшигч: дээр нь тохиргоо, пэйж, ажилтан, үйлдлийн бүртгэл, өгөгдөл устгах. Нууц үгийг ажилтанд өөрөө дамжуулна.${fbLogin?.appId ? ' Эсвэл ажилтан нэвтрэх хуудсанд "Facebook-ээр нэвтрэх" дарж хүсэлт илгээхэд энд гарч ирнэ.' : ''}</p></div>
      <div class="card">${users.length ? `<div class="tbl rows"><table><tr><th>Нэр</th><th>Эрх</th><th>Сүүлд нэвтэрсэн</th><th>Өөрчлөх</th></tr>${users.map(row).join('')}</table></div>` : empty(icon.leads, 'Ажилтан алга', 'Дээрээс нэмнэ үү. Одоо зөвхөн MCP_SECRET-ээр нэвтэрч байна.')}</div></div>`,
    { active: 'users', sub: 'Хүн бүр өөрийн нэр, нууц үгээр нэвтэрч, хийсэн үйлдэл нь бүртгэгдэнэ' });
  }));

  r.post('/admin/users', wrap(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 60);
    const username = String(req.body.username || '').trim().toLowerCase();
    const role = ['owner', 'staff'].includes(req.body.role) ? req.body.role : 'staff';
    if (!name || !/^[a-z0-9._-]{3,40}$/.test(username)) return back(res, '/admin/users', 'err', 'Нэр, нэвтрэх нэрээ шалгана уу (латин үсэг, тоо, 3-40 тэмдэгт).');
    if (username === OWNER_NAME) return back(res, '/admin/users', 'err', 'Энэ нэрийг эзэмшигч ашигладаг. Өөр нэр сонгоно уу.');
    const problem = passwordProblem(req.body.password);
    if (problem) return back(res, '/admin/users', 'err', problem);
    const created = await store.createUser({ username, name, role, passwordHash: hashPassword(req.body.password) });
    if (!created) return back(res, '/admin/users', 'err', 'Ийм нэвтрэх нэр бүртгэлтэй байна.');
    await log(req, 'user_add', username, role);
    return back(res, '/admin/users', 'ok', `${name} нэмэгдлээ.`);
  }));

  r.post('/admin/users/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    const role = ['owner', 'staff'].includes(req.body.role) ? req.body.role : null;
    const pw = String(req.body.password || '');
    if (pw) { const problem = passwordProblem(pw); if (problem) return back(res, '/admin/users', 'err', problem); }
    const ok = await store.updateUser(id, { role, active: req.body.active === 'on', passwordHash: pw ? hashPassword(pw) : null });
    if (!ok) return back(res, '/admin/users', 'err', 'Ажилтан олдсонгүй.');
    await log(req, 'user_change', `user ${id}`, `${role || ''}${req.body.active === 'on' ? ' active' : ' inactive'}${pw ? ' new password' : ''}`);
    return back(res, '/admin/users', 'ok', 'Хадгаллаа.');
  }));

  r.post('/admin/users/:id/decide', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    if (!['approve', 'reject'].includes(req.body.decision)) return back(res, '/admin/users', 'err', NO_DECISION);
    const approve = req.body.decision === 'approve';
    const role = ['owner', 'staff'].includes(req.body.role) ? req.body.role : 'staff';
    const ok = await store.decideUser(id, { approve, role: approve ? role : null });
    if (!ok) return back(res, '/admin/users', 'err', 'Хүсэлт олдсонгүй.');
    await log(req, approve ? 'user_approve' : 'user_reject', `user ${id}`, approve ? role : null);
    return back(res, '/admin/users', 'ok', approve ? 'Баталлаа. Тэр одоо Facebook-ээр нэвтэрч болно.' : 'Татгалзлаа.');
  }));

  // ---------- The owner's passkeys ----------
  // They log in as the MCP_SECRET owner, so only that login sees and changes them, not other owner accounts.
  r.use('/admin/passkey', (req, res, next) => (req.user.id === 0 ? next() : res.redirect(303, '/admin')));
  r.get('/admin/passkey', wrap(async (req, res) => {
    const keys = await passkeys.list();
    const [lock, withLock] = lockName(req.get('user-agent')); const next = safeNext(req.query.next);
    const script = passkeyScript({ mode: 'create', challenge: passkeys.challenge('add'), userId: passkeys.userId, known: keys.map((k) => k.id) });
    const button = (label) => `<form method="post" action="/admin/passkey/add"><input type="hidden" name="data">${next ? `<input type="hidden" name="next" value="${esc(next)}">` : ''}
      <button type="button" data-passkey${req.query.offer ? ' style="width:100%;justify-content:center"' : ''}>${icon.lock}${esc(label)}</button><p class="muted" data-passkey-msg role="status" style="margin:8px 0 0"></p></form>`;
    if (req.query.offer) {
      return res.send(bare('Нууц үггүй нэвтрэх', `<div class="login"><div class="card">${flash(req.query)}
        <h1 style="font-size:22px;margin:0 0 8px">Дараагийн удаа нууц үг бичихгүй</h1>
        <p class="muted" style="margin:0 0 16px;font-size:14px">${esc(withLock)} нэг дараад ордог болгоё. Нэг удаа тохируулна.</p>
        ${button(`${lock} тохируулах`)}
        <form method="post" action="/admin/passkey/later" style="margin-top:4px"><input type="hidden" name="next" value="${esc(next)}"><button class="sec" style="width:100%;justify-content:center">Дараа</button></form></div></div>${script}`));
    }
    const row = (k) => `<tr><td><b>${esc(k.device)}</b><div class="muted">Нэмсэн: ${esc(t(k.createdAt).slice(0, 10))}</div></td><td class="muted">${k.usedAt ? `Сүүлд: ${esc(rel(k.usedAt))}` : 'Ашиглаагүй'}</td>
      <td><form method="post" action="/admin/passkey/remove"><input type="hidden" name="id" value="${esc(k.id)}"><button class="sec">Хасах</button></form></td></tr>`;
    const again = res.locals.fresh ? '' : `<div class="note">Нэмэх, хасахад дахин нэвтэрсэн байх шаардлагатай. <a href="${loginUrl({ again: '1', next: '/admin/passkey' })}">Дахин нэвтрэх</a></div>`;
    return page(res, 'Нууц үггүй нэвтрэх', `${flash(req.query)}<div class="stack">${again}
      <div class="card"><h3>Энэ төхөөрөмж</h3><p class="muted">Тохируулсны дараа нэвтрэх хуудсанд ${esc(withLock)} нэг дараад орно. Царай, хурууны хээ тань төхөөрөмжөөсөө гарахгүй.</p>${button(`${lock} тохируулах`)}</div>
      <div class="card"><h3>Тохируулсан төхөөрөмж</h3>${keys.length ? `<div class="tbl rows"><table><tr><th>Төхөөрөмж</th><th>Ашигласан</th><th>Өөрчлөх</th></tr>${keys.map(row).join('')}</table></div>` : empty(icon.lock, 'Одоогоор алга')}
        <p class="muted" style="margin-bottom:0">Утсаа гээсэн бол эндээс хасна. MCP_SECRET солиход бүгд хүчингүй болно.</p></div></div>${script}`,
    { active: 'passkey', sub: 'Face ID, Touch ID эсвэл төхөөрөмжийнхөө түгжээгээр орох' });
  }));
  r.post('/admin/passkey/add', wrap(async (req, res) => {
    const next = safeNext(req.body.next); const device = deviceName(req.get('user-agent'));
    try { await passkeys.add(req.body.data, { origin: originOf(req), device }); } catch (e) {
      console.error('[admin] passkey not added:', e.message);
      return back(res, next ? `/admin/passkey?${new URLSearchParams({ offer: '1', next })}` : '/admin/passkey', 'err', 'Тохируулж чадсангүй. Дахин дарна уу.');
    }
    await log(req, 'passkey_add', null, device);
    return next ? res.redirect(303, next) : back(res, '/admin/passkey', 'ok', 'Тохирууллаа. Дараагийн удаа нууц үг бичихгүй.');
  }));
  r.post('/admin/passkey/later', (req, res) => {
    res.setHeader('Set-Cookie', `${LATER}=1; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${90 * 24 * 3600}`);
    res.redirect(303, safeNext(req.body.next) || '/admin');
  });
  r.post('/admin/passkey/remove', wrap(async (req, res) => {
    if (!await passkeys.remove(String(req.body.id || ''))) return back(res, '/admin/passkey', 'err', 'Төхөөрөмж олдсонгүй.');
    await log(req, 'passkey_remove');
    return back(res, '/admin/passkey', 'ok', 'Хаслаа.');
  }));

  // ---------- Audit log (owner only) ----------
  const ACTION_LABEL = {
    login: 'Нэвтэрсэн', logout: 'Гарсан', passkey_add: 'Нууц үггүй нэвтрэлт нэмсэн', passkey_remove: 'Нууц үггүй нэвтрэлт хассан', reply: 'Хариу бичсэн', pause: 'Ботыг зогсоосон', resume: 'Ботыг үргэлжлүүлсэн', delete_customer_data: 'Харилцагчийн өгөгдөл устгасан',
    lead: 'Лид шинэчилсэн', resolve_question: 'Асуулт шийдсэн', reopen_question: 'Асуултыг шийдээгүй болгосон', suggestion_done: 'Агентын санал хийсэн', suggestion_dismissed: 'Агентын санал хэрэггүй гэсэн', ops_run: 'Агент ажиллуулсан', agent_study: 'Агентаар судлуулсан', agent_task: 'Агентад ажил өгсөн', agent_task_cancel: 'Агентын ажлыг болиулсан', improve_done: 'Агентын сайжруулалтыг зөвшөөрсөн', improve_dismissed: 'Агентын сайжруулалтыг хаасан', improve_withdrawn: 'Сайжруулалтыг мөрдөхөө больсон', auto_reply_settings: 'Автомат хариулт тохируулсан', ice_breakers: 'Санал болгох асуулт засварласан',
    take_thread: 'Чат бот руу шилжүүлсэн', subscribe_page: 'Пэйж холбосон', telegram_test: 'Telegram тест', app_feed_subscribe: 'Meta аппад коммент холбосон', file_upload: 'Файл оруулсан', draft_approve: 'Пост баталсан', draft_reject: 'Пост татгалзсан', boost_suggest: 'Бүүстийн санал гаргуулсан', boost_start: 'Бүүст батлах товч дарсан', boost_stop: 'Бүүст зогсоосон', boost_change: 'Бүүстийн санал өөрчилсөн', boost_decline: 'Бүүст татгалзсан', boost_limits: 'Бүүстийн хязгаар тавьсан', boost_account: 'Зарын данс сонгосон', boost_disconnect: 'Зарын эрх салгасан', file_delete: 'Файл устгасан', user_add: 'Ажилтан нэмсэн', user_change: 'Ажилтан өөрчилсөн',
    fb_request: 'Facebook-ээр нэвтрэх хүсэлт илгээсэн', user_approve: 'Нэвтрэх хүсэлт баталсан', user_reject: 'Нэвтрэх хүсэлт татгалзсан',
  };
  r.get('/admin/audit', wrap(async (req, res) => {
    const who = req.query.user ? String(req.query.user).slice(0, 60) : null;
    const rows = await store.listAudit({ userName: who, limit: 300 });
    const names = [...new Set(rows.map((x) => x.user_name))];
    await page(res, 'Үйлдлийн бүртгэл', `<div class="stack">
      <div class="chips"><a class="chip${who ? '' : ' on'}" href="/admin/audit">Бүгд</a>${names.map((n) => `<a class="chip${n === who ? ' on' : ''}" href="/admin/audit?user=${encodeURIComponent(n)}">${esc(n)}</a>`).join('')}</div>
      <div class="card">${rows.length ? `<div class="tbl rows"><table><tr><th>Хэзээ</th><th>Хэн</th><th>Үйлдэл</th><th>Юун дээр</th><th class="hide-m">Дэлгэрэнгүй</th></tr>
      ${rows.map((x) => `<tr><td class="muted" style="white-space:nowrap">${esc(t(x.created_at))}</td><td>${esc(x.user_name)}</td><td>${esc(ACTION_LABEL[x.action] || x.action)}</td>
        <td>${/^chat \d+$/.test(x.target || '') ? `<a href="/admin/c/${esc(x.target.slice(5))}">${esc(x.target)}</a>` : esc(x.target || '')}</td><td class="muted hide-m">${esc((x.detail || '').slice(0, 160))}</td></tr>`).join('')}</table></div>`
    : empty(icon.check, 'Бүртгэл алга')}</div></div>`, { active: 'audit', sub: 'Сүүлийн 300 үйлдэл' });
  }));


  // ---------- Agency: office board and the approval queue for the content studio ----------
  const BOT_SVG = '<svg viewBox="0 0 34 34" aria-hidden="true"><rect x="5" y="8" width="24" height="19" rx="8" fill="var(--border)"/><rect x="9" y="13" width="16" height="8" rx="4" fill="var(--text)"/><circle class="eye" cx="13.5" cy="17" r="2"/><circle class="eye" cx="20.5" cy="17" r="2"/><path d="M17 8V4" stroke="var(--border)" stroke-width="2"/><circle cx="17" cy="3.5" r="2" fill="var(--s)"/></svg>';
  const PHASE = { 0: 'Идэвхтэй', 1: '1-р үе', 2: '2-р үе', 3: '3-р үе', 4: '4-р үе', 5: '5-р үе' };
  // datetime-local value ("2026-12-22T20:00") is local time; this turns it into a Date.
  const fromLocal = (v) => {
    if (!v) return null;
    const ms = Date.parse(`${String(v).slice(0, 16)}:00Z`);
    if (Number.isNaN(ms)) throw new Error('Цаг буруу байна.');
    return new Date(ms - tzOffsetMinutes * 60_000);
  };
  const toLocal = (d) => (d ? new Date(new Date(d).getTime() + tzOffsetMinutes * 60_000).toISOString().slice(0, 16) : '');

  const STATUS_PILL = { working: 'bot', done: 'good', waiting: 'human', idle: 'plain' };
  const agentName = new Map(AGENTS.map((a) => [a.key, a.name]));
  const agentPill = (s) => `<span class="pill ${STATUS_PILL[s] || 'plain'}">${esc(AGENT_STATUSES[s] || s)}</span>`;
  const draftLink = (id) => (id ? ` · <a href="/admin/approvals">пост #${esc(id)}</a>` : '');
  // Tolerates an office store without the history helpers (older deploys, tests).
  const doneCounts = async () => (agency.office.doneCounts ? agency.office.doneCounts() : {});

  // ---------- The office as a scene: people at their desks, the week's wall, waiting customers ----------
  const officeData = (req) => buildOffice({
    store, agency, listPages, tzOffsetMinutes, dailyCostUsd, owner: req.user?.role === 'owner',
    spentToday: async () => sumCost(await store.usageByModel(dayStart())),
  });
  const ASSETS = { 'office.js': 'text/javascript', 'office-scene.js': 'text/javascript', 'office.css': 'text/css' };
  r.get('/admin/assets/:file', wrap(async (req, res) => {
    const type = Object.hasOwn(ASSETS, req.params.file) ? ASSETS[req.params.file] : null;
    if (!type) return res.status(404).send('Not found');
    const body = await fs.readFile(new URL(`./admin/office/${req.params.file}`, import.meta.url));
    res.setHeader('Cache-Control', 'private, no-cache');
    return res.type(type).send(body);
  }));
  r.get('/admin/office/data', wrap(async (req, res) => (agency ? res.json(await officeData(req)) : res.status(404).send('Not found'))));
  // Small pictures of posts. The owner's alone, like the posts themselves.
  r.get('/admin/office/thumb/:id', ownerOnly, wrap(async (req, res) => {
    const d = /^\d{1,9}$/.test(req.params.id) && agency ? await agency.drafts.get(Number(req.params.id)) : null;
    const url = d && !d.video_url ? d.image_urls?.[0] : null;
    if (!/^https:\/\//.test(url || '')) return res.status(404).send('Not found');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    try {
      if (agency.thumb) return res.type('image/jpeg').send(await agency.thumb(url));
    } catch (e) { console.error('[admin/office] thumb:', e.message.slice(0, 200)); }
    return res.redirect(302, url);
  }));

  r.get('/admin/office', wrap(async (req, res, next) => {
    if (!agency) return page(res, 'Агентлаг', `<div class="card">${empty(icon.office, 'Агентлаг тохируулаагүй байна')}</div>`, { active: 'office' });
    if (req.query.view === 'list') return officeList(req, res, next);
    const d = await officeData(req);
    return page(res, 'Оффис', `<link rel="stylesheet" href="/admin/assets/office.css"><div class="of"><div class="of-grid" id="of-scene">${scene(d)}</div><div class="of-layer" id="of-layer" aria-hidden="true"></div></div>
      <div class="row" style="margin-top:14px"><button type="button" class="sec" id="of-still" aria-pressed="false">Хөдөлгөөн зогсоох</button><a class="btn sec" href="/admin/office?view=list">Жагсаалтаар харах</a></div>
      <div class="of-toast" id="of-toast" role="status"></div>
      <dialog class="of-dlg" id="of-dlg" aria-labelledby="of-h"><button type="button" class="of-x" data-a="close" aria-label="Хаах">×</button><div class="of-sheet" id="of-box"></div></dialog>
      <noscript><p class="note">Ажилтан дээр дарахад JavaScript хэрэгтэй. <a href="/admin/office?view=list">Жагсаалтаар харах</a></p></noscript>
      <script type="application/json" id="of-data">${JSON.stringify(d).replace(/</g, '\\u003c')}</script>
      <script type="module" src="/admin/assets/office.js"></script>`,
    { active: 'office', sub: `<span id="of-sub">${handsLine(d)}</span>` });
  }));

  // ---------- Boosts. Starting one is here and nowhere else: the owner's press on the amounts the page showed.
  const int = (v) => (/^\d{1,6}$/.test(String(v ?? '')) ? Number(v) : NaN);
  const cents = (v) => (/^\d{1,4}([.,]\d{1,2})?$/.test(String(v ?? '').trim()) ? Math.round(Number(String(v).trim().replace(',', '.')) * 100) : NaN);
  // A refusal the owner should read is said as it is; anything else is logged and said in general words.
  const boostAnswer = (fn) => async (req, res) => {
    if (!agency?.boosts) return res.status(404).json({ ok: false, message: 'Бүүст холбогдоогүй байна.' });
    try { return res.json({ ok: true, message: await fn(req, int(req.params.id)) }); } catch (e) {
      if (!(e instanceof BoostError)) console.error('[admin/boosts]', e.message);
      return res.json({ ok: false, message: e instanceof BoostError ? e.message : 'Алдаа гарлаа. Дахин нээж төлөвийг нь шалгана уу.' });
    }
  };
  const byOf = (req) => req.user?.name || '?';
  r.post('/admin/office/boosts/suggest', boostAnswer(async (req) => { const b = await agency.boosts.suggest(); await log(req, 'boost_suggest', `boost ${b.id}`); return `Analyst #${b.id} саналыг ширээн дээр чинь тавилаа.`; }));
  r.post('/admin/office/boosts/:id/change', boostAnswer(async (req, id) => {
    const b = await agency.boosts.change(id, { rev: int(req.body.rev), budgetCents: cents(req.body.budget), days: int(req.body.days), ageMin: int(req.body.age_min), ageMax: int(req.body.age_max) });
    await log(req, 'boost_change', `boost ${id}`, `${usd(b.budget_cents)}, ${b.days} days, ${b.age_min}-${b.age_max}`);
    return 'Хадгаллаа. Шинэ дүнг нь хараад батална уу.';
  }));
  r.post('/admin/office/boosts/:id/approve', boostAnswer(async (req, id) => {
    const v = { rev: int(req.body.rev), budgetCents: int(req.body.cents), days: int(req.body.days), by: byOf(req) };
    await log(req, 'boost_start', `boost ${id}`, `pressed: up to ${usd(v.budgetCents)}, ${v.days} days`);
    await agency.boosts.approve(id, v);
    return `Бүүст эхэллээ: ${usd(v.budgetCents)} хүртэл, ${v.days} хоног. Meta зарыг эхлээд шалгана.`;
  }));
  r.post('/admin/office/boosts/:id/decline', boostAnswer(async (req, id) => { await agency.boosts.decline(id, { by: byOf(req) }); await log(req, 'boost_decline', `boost ${id}`); return 'Татгалзлаа. Юу ч эхлээгүй.'; }));
  r.post('/admin/office/boosts/:id/stop', boostAnswer(async (req, id) => {
    await log(req, 'boost_stop', `boost ${id}`);
    const b = await agency.boosts.stop(id);
    return `Зогслоо. Зарцуулсан: ${b.spend_cents === null ? 'Meta тооцоолж байна' : usd(b.spend_cents)}.`;
  }));

  // Limits, and the connection to the ad account.
  r.get('/admin/boosts', wrap(async (req, res) => {
    if (!agency?.boosts) return page(res, 'Бүүст', `<div class="card">${empty(icon.bolt, 'Бүүст тохируулаагүй байна')}</div>`, { active: 'office' });
    const v = await agency.boosts.view(); const L = v.link;
    const dollars = (c) => (c ? String(c / 100) : '');
    const field = (name, label, c, hint) => `<label class="field"><span>${label}</span><input name="${name}" inputmode="decimal" value="${esc(dollars(c))}" placeholder="0" required><small>${hint}</small></label>`;
    const pct = v.limits ? Math.min(100, 100 * v.usedCents / v.limits.monthCents) : 0;
    const limits = `<div class="card"><h3>Зардлын хязгаар</h3>
      ${v.limits ? `<div class="row"><span class="grow">Энэ сард</span><b>${usd(v.usedCents)} / ${usd(v.limits.monthCents)}</b></div><div class="meter${pct >= 80 ? ' warn' : ''}" style="margin:8px 0 14px"><span style="width:${pct.toFixed(1)}%"></span></div>` : '<p class="muted">Хоёр тоогоо тавих хүртэл ямар ч бүүст эхлэхгүй.</p>'}
      <form method="post" action="/admin/boosts/limits" class="stack">${field('boost', 'Нэг бүүстэд хамгийн ихдээ, $', v.limits?.boostCents, 'Үүнээс том саналыг баталж болохгүй.')}${field('month', 'Нэг сард нийтдээ, $', v.limits?.monthCents, 'Явж байгаа бүүст бүтэн төсвөөрөө тооцогдоно. Ads Manager-аас өөрөө хийсэн зар орохгүй.')}<button>Хадгалах</button></form>
      <p class="muted" style="margin-bottom:0">Хоёуланг нь 0 болговол бүүст унтарна. Meta татвар нэмдэг бол энэ дүнгээс гадуур суутгана.</p></div>`;
    const choose = L?.alive && L.accounts.length ? `<form method="post" action="/admin/boosts/account" class="row"><select name="account" aria-label="Зарын данс" class="grow">${L.accounts.map((a) => `<option value="${esc(a.id)}"${a.id === L.account?.id ? ' selected' : ''}>${esc(a.name)} · ${esc(a.id)} · ${esc(a.currency)}</option>`).join('')}</select><button class="sec">${L.account ? 'Солих, шалгах' : 'Сонгох'}</button></form>` : '';
    const connect = `<div class="card"><h3>Meta-гийн зарын данс</h3>
      ${L ? `<p>${L.alive ? `<span class="pill good">Холбогдсон</span> ${esc(L.name)}${L.expiresAt ? `, ${esc(t(L.expiresAt).slice(0, 10))} хүртэл` : ''}` : '<span class="pill bad">Хугацаа дууссан</span>'}${L.account ? `<br>Данс: <b>${esc(L.account.name)}</b> (${esc(L.account.id)})` : ''}</p>${choose}` : `<ol style="padding-left:20px;margin-top:0"><li><a href="https://developers.facebook.com/apps/${esc(appId)}/use_cases/" target="_blank" rel="noopener">Meta-гийн апп</a> дээр <b>Add use cases</b> → <b>Create &amp; manage ads with Marketing API</b> → <b>Save</b>. Дараа нь түүний <b>Customize</b> дотроос <b>pages_manage_ads</b>-ийг <b>Add</b>.</li><li>Доорх товчоор нэвтэрнэ. Асуувал одоо холбоотой пэйжүүдээ <b>бүгдийг нь</b> сонгосон хэвээр үлдээнэ, эс бөгөөс ботын холболт тасарч магадгүй.</li><li>Зарын дансаа сонгоно.</li></ol>`}
      ${adsLogin ? `<div class="row" style="margin-top:12px"><form method="post" action="/admin/boosts/connect" style="margin:0"><button${L?.alive ? ' class="sec"' : ''}>${L ? 'Дахин холбох' : 'Meta-гийн зарын эрх холбох'}</button></form>${L ? '<form method="post" action="/admin/boosts/disconnect" style="margin:0"><button class="sec">Салгах</button></form>' : ''}</div>` : '<p class="muted">FB_APP_ID, FB_APP_SECRET тохируулаагүй байна.</p>'}
      <p class="muted" style="margin-bottom:0">Карт, цэнэглэлтийг зөвхөн Meta дээр өөрөө өөрчилнө. Энд картын мэдээлэл хадгалагдахгүй.</p></div>`;
    const rows = v.rows.length ? `<div class="tbl rows"><table><tr><th>Бүүст</th><th>Төлөв</th><th class="num">Зарцуулсан</th><th class="num">Төсөв</th><th class="num">Чат</th></tr>${v.rows.map((b) => `<tr><td>#${b.id} ${esc(b.page_name)}: ${esc(b.post_text.split('\n')[0].slice(0, 70))}<div class="muted">${esc(t(b.decided_at || b.created_at))}${b.decided_by ? `, ${esc(b.decided_by)}` : ''}${b.error ? `. ${esc(b.error)}` : ''}</div></td><td>${esc(BOOST_STATUSES[b.status] || b.status)}</td><td class="num">${b.spend_cents === null ? '' : usd(b.spend_cents)}</td><td class="num">${usd(b.budget_cents)}</td><td class="num">${b.chats ?? ''}</td></tr>`).join('')}</table></div>` : empty(icon.bolt, 'Бүүст хараахан алга');
    return page(res, 'Бүүстийн тохиргоо', `<div class="stack"><a class="muted" href="/admin/office">← Оффис</a>${flash(req.query)}<div class="flash ${v.missing.length ? 'err' : 'ok'}">${v.missing.length ? `Бүүст унтраалттай. ${esc(v.missing.join('. '))}.` : 'Бүүст бэлэн. Санал бүрийг оффисоосоо өөрөө батална.'}</div><div class="cols">${limits}${connect}</div><div class="card"><h3>Түүх</h3>${rows}</div></div>`, { active: 'office', sub: 'Зарын данс, зардлын хязгаар' });
  }));
  const boostForm = (fn) => wrap(async (req, res) => {
    if (!agency?.boosts) return res.status(404).send('Not found');
    try { return back(res, '/admin/boosts', 'ok', await fn(req)); } catch (e) { if (!(e instanceof BoostError)) throw e; return back(res, '/admin/boosts', 'err', e.message); }
  });
  r.post('/admin/boosts/limits', boostForm(async (req) => {
    const v = await agency.boosts.setLimits({ boostCents: cents(req.body.boost), monthCents: cents(req.body.month) });
    await log(req, 'boost_limits', null, v ? `one ${usd(v.boostCents)}, month ${usd(v.monthCents)}` : 'off');
    return v ? `Хязгаар: нэг бүүст ${usd(v.boostCents)}, сард ${usd(v.monthCents)}.` : 'Бүүстийг унтраалаа.';
  }));
  r.post('/admin/boosts/account', boostForm(async (req) => { const a = await agency.boosts.chooseAccount(String(req.body.account || '')); await log(req, 'boost_account', a.id, a.name); return `${a.name} дансыг сонголоо. Meta холболтыг зөвшөөрч байна.`; }));
  r.post('/admin/boosts/disconnect', boostForm(async (req) => { await agency.boosts.disconnect(); await log(req, 'boost_disconnect'); return 'Салгалаа.'; }));
  r.post('/admin/boosts/connect', wrap(async (req, res) => {
    if (!adsLogin) return back(res, '/admin/boosts', 'err', 'Meta апп тохируулаагүй байна.');
    const { url, cookie } = adsLogin(baseOf(req));
    res.append('Set-Cookie', cookie);
    return res.redirect(303, url);
  }));

  // The same as a plain list, with the last changes.
  async function officeList(req, res) {
    const [rows, logRows, pending, done, proposals] = await Promise.all([agency.office.list(), agency.office.log(30), agency.drafts.countPending(), doneCounts(), agency.ops ? agency.ops.countSuggestions() : 0]);
    const by = new Map(rows.map((x) => [x.agent, x]));
    const count = { working: 0, done: 0, waiting: 0, idle: 0 };
    const desks = AGENTS.map((a) => {
      const v = by.get(a.key);
      let s = v && AGENT_STATUSES[v.status] ? v.status : 'idle';
      if (a.key === 'support' && !v) s = 'working';
      count[s]++;
      const later = a.phase > ACTIVE_PHASE && !v;
      const task = v?.task || (a.key === 'support' && !v ? 'Messenger чат, комментод хариулж байна' : later ? `${PHASE[a.phase]}-д нэмэгдэнэ` : 'Даалгавар хүлээж байна');
      const prog = Number.isFinite(v?.progress) ? Math.max(0, Math.min(100, v.progress)) : null;
      const d = done[a.key];
      return `<article class="desk${later ? ' later' : ''}" data-s="${s}">
        <a class="who" href="/admin/office/${esc(a.key)}"><div class="bot">${BOT_SVG}</div><div><b>${esc(a.name)}</b><span>${esc(a.role)}</span></div></a>
        <div class="row"><span class="st">${esc(AGENT_STATUSES[s])}</span>${s === 'working' ? '<span class="typing"><i></i><i></i><i></i></span>' : ''}<span class="muted" style="margin-left:auto">${esc(PHASE[a.phase])}</span></div>
        <div class="task">${esc(task)}</div>${v?.note ? `<div class="muted">${esc(v.note)}</div>` : ''}
        ${prog !== null ? `<div class="bar"><i style="width:${prog}%"></i></div>` : ''}
        <div class="muted">${v ? `${esc(rel(v.updated_at))}${draftLink(v.draft_id)}` : '&nbsp;'}</div>
        <a class="muted" href="/admin/office/${esc(a.key)}">${d?.week ? `7 хоногт ${esc(d.week)} ажил дууссан` : 'Хийсэн ажил'} →</a></article>`;
    }).join('');
    const kpis = `<div class="kpis k4">${kpi('Ажиллаж байна', count.working)}${kpi('Хүлээгдэж байна', count.waiting)}${kpi('Дууссан', count.done)}${kpi('Таны зөвшөөрөл хүлээж буй пост', pending, { href: '/admin/approvals' })}</div>${proposals ? `<div class="flash ok">Агентуудын ${esc(proposals)} санал шийдвэр хүлээж байна: <a href="/admin/office/sales">Sales</a>, <a href="/admin/office/kb">Librarian</a></div>` : ''}`;
    const timeline = logRows.length ? `<div class="tbl rows"><table>${logRows.map((x) => `<tr><td class="muted" style="white-space:nowrap">${esc(t(x.created_at))}</td><td><a href="/admin/office/${esc(x.agent)}"><b>${esc(agentName.get(x.agent) || x.agent)}</b></a></td><td>${esc(AGENT_STATUSES[x.status] || x.status)}${x.task ? `. ${esc(x.task)}` : ''}</td></tr>`).join('')}</table></div>` : empty(icon.check, 'Одоогоор өөрчлөлт алга');
    await page(res, 'Агентлагийн оффис', `<div class="stack">${kpis}<div class="office">${desks}</div>
      <div class="card"><h3 style="margin:0 0 10px">Сүүлийн өөрчлөлтүүд</h3>${timeline}</div>
      <p class="muted">Агент дээр дарж түүний хийсэн ажлын түүхийг харна. Хуудас 30 секунд тутам шинэчлэгдэнэ.</p></div>
      <script>setTimeout(()=>location.reload(),30000)</script>`, { active: 'office', sub: 'Агент бүрийн одоогийн ажил', actions: '<a class="btn sec" href="/admin/office">Оффис</a>' });
  }

  // One agent: what it is doing now and everything it finished (history kept LOG_DAYS days).
  r.get('/admin/office/:agent', wrap(async (req, res) => {
    const a = AGENTS.find((x) => x.key === req.params.agent);
    if (!agency || !a) return page(res, 'Агентлаг', `<div class="card">${empty(icon.office, 'Ийм агент алга')}</div>`, { active: 'office' });
    const all = req.query.show === 'all';
    const [rows, logRows, done] = await Promise.all([agency.office.list(), agency.office.log(300, a.key), doneCounts()]);
    const v = rows.find((x) => x.agent === a.key);
    const s = v && AGENT_STATUSES[v.status] ? v.status : 'idle';
    const prog = Number.isFinite(v?.progress) ? Math.max(0, Math.min(100, v.progress)) : null;
    const d = done[a.key] || {};
    const items = all ? logRows : logRows.filter((x) => x.status === 'done');
    const now = `<article class="desk" data-s="${s}">
      <div class="who"><div class="bot">${BOT_SVG}</div><div><b>${esc(a.name)}</b><span>${esc(a.role)}</span></div></div>
      <div class="row"><span class="st">${esc(AGENT_STATUSES[s])}</span>${s === 'working' ? '<span class="typing"><i></i><i></i><i></i></span>' : ''}<span class="muted" style="margin-left:auto">${esc(PHASE[a.phase])}</span></div>
      <div class="task">${esc(v?.task || 'Даалгавар хүлээж байна')}</div>${v?.note ? `<div class="muted">${esc(v.note)}</div>` : ''}
      ${prog !== null ? `<div class="bar"><i style="width:${prog}%"></i></div>` : ''}
      <div class="muted">${v ? `${esc(rel(v.updated_at))}${draftLink(v.draft_id)}` : '&nbsp;'}</div></article>`;
    const kpis = `<div class="kpis">${kpi('7 хоногт дууссан', d.week || 0)}${kpi('30 хоногт дууссан', d.month || 0)}${kpi('Сүүлд дууссан', d.last_done_at ? rel(d.last_done_at) : '—')}</div>`;
    const tabs = `<div class="chips"><a class="chip${all ? '' : ' on'}" href="/admin/office/${esc(a.key)}">Хийсэн ажил</a><a class="chip${all ? ' on' : ''}" href="/admin/office/${esc(a.key)}?show=all">Бүх өөрчлөлт</a></div>`;
    const list = items.length ? `<div class="tbl rows"><table><tr><th>Хэзээ</th><th>Төлөв</th><th>Ажил</th></tr>${items.map((x) => `<tr><td class="muted" style="white-space:nowrap">${esc(t(x.created_at))}</td><td>${agentPill(x.status)}</td>
      <td>${esc(x.task || '')}${x.note ? `<div class="muted">${esc(x.note)}</div>` : ''}${x.draft_id ? `<div class="muted">${draftLink(x.draft_id).slice(3)}</div>` : ''}</td></tr>`).join('')}</table></div>`
      : empty(icon.check, all ? 'Одоогоор өөрчлөлт алга' : 'Одоогоор дууссан ажил алга');
    const ops = `${await opsSection(req, a.key)}${await improveSection(req, a.key)}`;
    await page(res, a.name, `<div class="stack"><a class="muted" href="/admin/office">← Оффис</a>${flash(req.query)}<div class="office">${now}</div>${ops}${kpis}${tabs}
      <div class="card">${list}</div><p class="muted">Сүүлийн ${LOG_DAYS} хоногийн түүх.</p></div>`, { active: 'office', sub: 'Одоо юу хийж байна, юу хийсэн' });
  }));

  // Operations agents (sales, kb, analyst, manager): their proposals waiting for a person, their latest
  // report, and a button to run them now. Proposals are never acted on by themselves.
  const OPS_AGENTS = ['sales', 'kb', 'analyst', 'manager'];
  const SUGGESTION_HINT = {
    sales: 'Дагах зурвасын ноорог. Харилцагчид илгээхээс өмнө уншиж засаад чатаас өөрөө илгээнэ.',
    kb: 'Мэдлэгийн санд нэмэх хэсгийн ноорог. Батлагдсаныг мэдлэгийн файлд нэмэх нь хүний ажил.',
  };
  async function opsSection(req, key) {
    if (!agency.ops || !OPS_AGENTS.includes(key)) return '';
    const [items, reports] = await Promise.all([
      agency.ops.listSuggestions({ agent: key, status: 'pending', limit: 30 }).then((r) => r.filter((x) => !isImprove(x))),
      agency.ops.latestReports({ agent: key, limit: 1 }),
    ]);
    const run = agency.runOps && req.user?.role === 'owner' ? `<form method="post" action="/admin/office/${esc(key)}/run" style="margin:0"><button class="btn">Одоо ажиллуулах</button></form>` : '';
    const list = items.length ? items.map((x) => `<div class="card" style="margin:8px 0"><b>${esc(x.title)}</b>
        <div style="white-space:pre-wrap;margin:6px 0">${esc(x.body)}</div>
        <div class="row">${x.ref?.startsWith('lead:') ? '<a class="btn sec" href="/admin/leads">Лид харах</a>' : ''}
          <form method="post" action="/admin/office/suggestions/${esc(x.id)}" style="margin:0"><input type="hidden" name="status" value="done"><button class="btn">Болсон</button></form>
          <form method="post" action="/admin/office/suggestions/${esc(x.id)}" style="margin:0"><input type="hidden" name="status" value="dismissed"><button class="btn sec">Хэрэггүй</button></form>
          <span class="muted" style="margin-left:auto">${esc(rel(x.created_at))}</span></div></div>`).join('')
      : empty(icon.check, 'Шийдвэр хүлээж буй санал алга');
    const rep = reports[0] ? `<div class="card"><h3 style="margin:0 0 6px">Сүүлийн тайлан</h3><div class="muted">${esc(t(reports[0].created_at))}</div><div style="white-space:pre-wrap;margin-top:6px">${esc(reports[0].text)}</div></div>` : '';
    return `<div class="card"><div class="row"><h3 style="margin:0">Таны шийдвэр хүлээж буй санал</h3><span style="margin-left:auto">${run}</span></div>
      ${SUGGESTION_HINT[key] ? `<p class="muted">${esc(SUGGESTION_HINT[key])}</p>` : ''}${list}</div>${rep}`;
  }

  // What the agent looked into while idle and how it wants to work better. The owner's: it quotes posts, and an
  // accepted change goes into the agent's instructions.
  async function improveSection(req, key) {
    if (!agency.ops || !agency.studyStore || req.user?.role !== 'owner') return '';
    const [open, accepted, studies] = await Promise.all([
      agency.ops.listSuggestions({ agent: key, status: 'pending', limit: 30 }), agency.ops.listSuggestions({ agent: key, status: 'done', limit: 50 }), agency.studyStore.list({ days: 90, limit: 200 }),
    ]);
    const form = (id, status, label, sec) => `<form method="post" action="/admin/office/suggestions/${esc(id)}" style="margin:0"><input type="hidden" name="status" value="${status}"><button class="btn${sec ? ' sec' : ''}">${label}</button></form>`;
    const ideas = open.filter(isImprove).map((x) => `<div class="card" style="margin:8px 0"><b>${esc(x.title)}</b><div style="margin:6px 0">${esc(x.body)}</div><div class="row">${form(x.id, 'done', 'Зөвшөөрөх')}${form(x.id, 'dismissed', 'Хэрэггүй', true)}</div></div>`).join('');
    const rules = accepted.filter(isImprove).slice(0, 5).map((x) => `<div class="row" style="margin:8px 0"><span class="grow">${esc(x.title)}</span>${form(x.id, 'withdrawn', 'Болих', true)}</div>`).join('');
    const mine = studies.filter((s) => s.agent === key && s.finding).slice(0, 5).map((s) => `<li style="margin:8px 0"><span class="muted">${esc(t(s.finished_at || s.created_at))}</span> <b>${esc(s.topic || '')}</b><br>${esc(s.finding)}</li>`).join('');
    const run = agency.study ? `<form method="post" action="/admin/office/${esc(key)}/study" style="margin:0 0 0 auto"><button class="btn sec">Одоо судлуулах</button></form>` : '';
    return `<div class="card"><div class="row"><h3 style="margin:0">Ажлаа сайжруулах нь</h3>${run}</div>
      <p class="muted">Ажилгүй цагаараа өөрийн үр дүнг судалж, өөрчлөлт санал болгоно. Зөвшөөрсөн нь${key === 'support' ? ' ботын зааварт оруулах ажил болж тэмдэглэгдэнэ.' : ' дараагийн ажлаасаа эхлэн мөрдөх дүрэм болно.'}</p>
      ${ideas || '<p>Шинэ санал алга.</p>'}${rules ? `<h3 style="margin:14px 0 4px">Мөрдөж байгаа</h3>${rules}` : ''}${mine ? `<h3 style="margin:14px 0 4px">Судалгаанууд</h3><ul style="padding-left:18px;margin:0">${mine}</ul>` : ''}</div>`;
  }
  r.post('/admin/office/:agent/study', wrap(async (req, res) => {
    const key = req.params.agent; const url = `/admin/office/${key}`;
    if (!agency?.study || !AGENTS.some((a) => a.key === key)) return res.status(400).send('Bad request');
    if (req.user?.role !== 'owner') return answer(req, res, url, 'err', 'Зөвхөн эзэмшигч судлуулна.');
    if ((await agency.studyStore.list({ days: 1 })).some((s) => s.agent === key && Date.now() - new Date(s.created_at) < 2 * 60_000)) return answer(req, res, url, 'err', 'Сая л судалсан. Хэдэн минутын дараа дахин оролдоно уу.');
    await log(req, 'agent_study', key);
    try {
      const x = await agency.study(key);
      const ok = x.status === 'done';
      return answer(req, res, url, ok ? 'ok' : 'err', ok ? (x.proposal ? 'Судалж дуусаад нэг санал гаргалаа.' : 'Судалж дууслаа. Өөрчлөх санал гараагүй.') : x.status === 'off' ? 'AI холбогдоогүй байна.' : 'Судлах бүртгэл хараахан цөөн байна.');
    } catch (e) { return answer(req, res, url, 'err', `Судалгаа амжилтгүй: ${e.message.slice(0, 150)}`); }
  }));

  // ---------- The owner's chat with an agent
  const chatOf = async (key) => {
    const [rows, open] = await Promise.all([agency.chatStore.list(key), agency.tasks.list({ open: true })]);
    await agency.chatStore.seen(key);
    return {
      ok: true, messages: rows.map((m) => ({ id: m.id, role: m.role, text: m.text, draft_id: m.draft_id, when: t(m.created_at) })),
      tasks: open.filter((x) => x.agent === key || x.asked_in === key).reverse().map((x) => ({ id: x.id, agent: x.agent, kind: x.kind, status: x.status, text: x.text })),
    };
  };
  const chatty = (req) => agency?.chat && agency.chatStore && agency.tasks && AGENTS.some((a) => a.key === req.params.agent);
  r.get('/admin/office/:agent/chat', ownerOnly, wrap(async (req, res) => (chatty(req) ? res.json(await chatOf(req.params.agent)) : res.status(404).json({ ok: false, message: 'Чат холбогдоогүй байна.' }))));
  r.post('/admin/office/:agent/chat', ownerOnly, wrap(async (req, res) => {
    if (!chatty(req)) return res.status(404).json({ ok: false, message: 'Чат холбогдоогүй байна.' });
    try {
      const { started } = await agency.chat(req.params.agent, req.body.text);
      for (const x of started) await log(req, 'agent_task', `${x.agent} ${x.kind} #${x.id}`, x.text);
    } catch (e) {
      if (!(e instanceof ChatError)) console.error('[admin/office] chat:', e.message);
      return res.json({ ok: false, message: e instanceof ChatError ? e.message : 'Чат ажиллахгүй байна. Дараа дахин оролдоно уу.' });
    }
    return res.json(await chatOf(req.params.agent));
  }));
  r.post('/admin/office/tasks/:id/cancel', ownerOnly, wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!agency?.tasks || !Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, message: 'Bad request' });
    const ok = await agency.tasks.cancel(id);
    if (ok) await log(req, 'agent_task_cancel', id);
    return res.json({ ok, message: ok ? 'Болиуллаа.' : 'Аль хэдийн эхэлсэн эсвэл дууссан байна.' });
  }));

  r.post('/admin/office/suggestions/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const st = String(req.body.status || '');
    if (!agency?.ops || !Number.isInteger(id) || id <= 0 || !['done', 'dismissed', 'withdrawn'].includes(st)) return res.status(400).send('Bad request');
    // A change to how an agent works is the owner's decision; lead and knowledge proposals stay open to staff.
    const open = await agency.ops.listSuggestions({ status: 'pending', limit: 200 });
    const own = st === 'withdrawn' || open.some((x) => x.id === id && isImprove(x));
    const home = req.get('referer')?.includes('/admin/office/') ? new URL(req.get('referer')).pathname : '/admin/office?view=list';
    if (own && req.user?.role !== 'owner') return answer(req, res, home, 'err', 'Энэ саналыг зөвхөн эзэмшигч шийднэ.');
    if (own) {
      const ok = st === 'withdrawn' ? await agency.ops.withdraw(id, { by: req.user?.name || '?' }) : await agency.ops.decide(id, { status: st, by: req.user?.name || '?' });
      if (ok) await log(req, `improve_${st}`, id);
      return answer(req, res, home, ok ? 'ok' : 'err', !ok ? 'Аль хэдийн шийдэгдсэн байна.' : st === 'done' ? 'Зөвшөөрлөө. Дараагийн ажлаасаа мөрдөнө.' : st === 'withdrawn' ? 'Мөрдөхөө больсон.' : 'Саналыг хаалаа.');
    }
    const p = st === 'done' ? (await agency.ops.listSuggestions({ agent: 'kb', status: 'pending', limit: 100 })).find((x) => x.id === id) : null;
    const ok = await agency.ops.decide(id, { status: st, by: req.user?.name || '?' });
    // Knowledge added: the questions that asked for it are resolved with it.
    if (ok && p?.ref) for (const e of await store.listEvents({ kinds: ['unknown', 'handoff'], resolved: false, limit: 500 })) if (questionRef(e.brand, e.question || e.detail) === p.ref) await store.resolveEvent(e.id);
    await log(req, `suggestion_${st}`, id);
    answer(req, res, home, ok ? 'ok' : 'err', ok ? 'Тэмдэглэлээ' : 'Аль хэдийн шийдэгдсэн байна');
  }));

  r.post('/admin/office/:agent/run', wrap(async (req, res) => {
    const key = req.params.agent;
    if (!agency?.runOps || !OPS_AGENTS.includes(key)) return res.status(400).send('Bad request');
    if (req.user?.role !== 'owner') return back(res, `/admin/office/${key}`, 'err', 'Зөвхөн эзэмшигч ажиллуулна');
    await log(req, 'ops_run', key);
    try {
      await agency.runOps[key]();
      back(res, `/admin/office/${key}`, 'ok', 'Ажиллаж дууслаа');
    } catch (e) {
      back(res, `/admin/office/${key}`, 'err', e.message.slice(0, 200));
    }
  }));

  r.get('/admin/approvals', wrap(async (req, res) => {
    if (!agency) return page(res, 'Зөвшөөрөл', `<div class="card">${empty(icon.approve, 'Агентлаг тохируулаагүй байна')}</div>`, { active: 'approvals' });
    const tab = DRAFT_STATUSES[req.query.status] ? req.query.status : 'pending';
    // ?post=12 (the link in a Telegram alert) puts that post first, whatever its status is by now.
    const postId = /^\d{1,9}$/.test(String(req.query.post || '')) ? Number(req.query.post) : null;
    const [list, pages, asked] = await Promise.all([agency.drafts.list({ status: tab, limit: 50 }), listPages().catch(() => []), postId ? agency.drafts.get(postId) : null]);
    const rows = asked ? [asked, ...list.filter((d) => d.id !== asked.id)] : list;
    const pageName = new Map(pages.map((p) => [p.id, p.name]));
    const tabs = `<div class="chips">${Object.entries(DRAFT_STATUSES).map(([k, l]) => `<a class="chip${k === tab ? ' on' : ''}" href="/admin/approvals?status=${k}">${esc(l)}</a>`).join('')}</div>`;
    const imgs = (d) => (d.video_url ? `<video src="${esc(d.video_url)}" controls preload="metadata" playsinline></video>`
      : (d.image_urls || []).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Постер" loading="lazy"></a>`).join('') || '<div class="muted">Зураггүй пост</div>');
    // An approved post that Meta holds for a later time reads "Товлогдсон", not "Нийтэлсэн".
    const draftLabel = (d) => (d.status === 'published' && d.result?.scheduled && d.schedule_at && new Date(d.schedule_at) > new Date()
      ? `Товлогдсон · ${t(d.schedule_at)}` : d.status === 'published' ? 'Нийтэлсэн' : DRAFT_STATUSES[d.status] || d.status);
    const criticLine = (c) => (c ? `Critic: ${esc(c.score)}/10${c.notes ? ` · ${esc(c.notes)}` : ''}` : '');
    // A post can join a bulk approval only with a time far enough ahead: a bulk press never publishes at once.
    const canPick = (d) => d.status === 'pending' && d.schedule_at && new Date(d.schedule_at) - Date.now() > 11 * 60_000;
    const pickLine = (d) => (d.status !== 'pending' ? '' : canPick(d)
      ? `<label class="pick"><input type="checkbox" form="bulk" name="ids" value="${esc(d.id)}"${criticWarns(d.critic) ? ' data-warn' : ''} data-pick><span>Бөөнөөр батлахад сонгох</span><b>${esc(t(d.schedule_at).slice(5))}</b></label>`
      : `<div class="pick off"><span>${d.schedule_at ? 'Цаг нь өнгөрсөн' : 'Цаггүй'} тул тусад нь батална</span></div>`);
    // The form's first submit button is a disabled one: browsers press the first one when Enter is hit in a
    // field, so Enter does nothing here and only a real press of Батлах or Татгалзах decides.
    const card = (d) => `<div class="card" id="draft-${esc(d.id)}">${pickLine(d)}<div class="draft"><div class="thumbs">${imgs(d)}</div><div class="stack">
      <div class="row"><b>#${esc(d.id)} · ${esc(pageName.get(d.page_id) || d.brand || d.page_id)}${d.video_url ? ' · Reel' : ''}</b><span class="pill">${esc(draftLabel(d))}</span><span class="muted" style="margin-left:auto">${esc(rel(d.created_at))}</span></div>
      ${d.idea ? `<div class="muted">Санаа: ${esc(d.idea)}</div>` : ''}${d.critic ? `<div class="${criticWarns(d.critic) ? 'note warn' : 'muted'}">${criticLine(d.critic)}</div>` : ''}
      ${d.status === 'pending' ? `<form method="post" action="/admin/approvals/${esc(d.id)}" class="stack">
        <button type="submit" disabled aria-hidden="true" style="display:none"></button>
        <label class="field"><span>Caption</span><textarea name="caption" maxlength="5000">${esc(d.caption)}</textarea></label>
        <label class="field"><span>Нийтлэх цаг (Улаанбаатар). Хоосон бол батлахад шууд нийтэлнэ.</span><input type="datetime-local" name="schedule_at" value="${esc(toLocal(d.schedule_at))}"></label>
        <label class="field"><span>Татгалзах шалтгаан (агентууд дараагийн удаа засна)</span><input name="note" maxlength="500"></label>
        <div class="row"><button name="decision" value="approve">${icon.check}Батлах</button><button class="sec" name="decision" value="reject">Татгалзах</button></div></form>`
    : `<div style="white-space:pre-wrap">${esc(d.caption)}</div>
      <div class="muted">${d.decided_by ? `${esc(d.decided_by)} · ${esc(t(d.decided_at))}` : ''}${d.schedule_at ? ` · Нийтлэх: ${esc(t(d.schedule_at))}` : ''}</div>
      ${d.note ? `<div class="note">${esc(d.note)}</div>` : ''}${d.error ? `<div class="flash err">${esc(d.error)}</div>` : ''}`}
    </div></div></div>`;
    await page(res, 'Зөвшөөрөл', `${flash(req.query)}<div class="stack">${tabs}
      ${rows.length ? rows.map(card).join('') : `<div class="card">${empty(icon.approve, tab === 'pending' ? 'Зөвшөөрөл хүлээж буй пост алга' : 'Пост алга')}</div>`}
      <p class="muted">Агентууд пост бэлдэж энд оруулна. Таны батласан пост л Facebook-т нийтлэгдэнэ.</p>
      ${rows.filter(canPick).length > 1 ? `<form id="bulk" method="post" action="/admin/approvals/bulk" class="bulkbar"><button type="submit" disabled aria-hidden="true" style="display:none"></button>
        <label class="row"><input type="checkbox" data-pick-all><span>Бүгд<small>анхааруулгатайгаас бусад</small></span></label><button name="decision" value="approve-many" data-bulk>${icon.check}<span>Сонгосныг товлох</span></button></form>` : ''}</div>`, { active: 'approvals', sub: 'Контент студийн бэлдсэн постууд' });
  }));

  // Several posts with one press. Each goes through the same checks as a single approval, one after another;
  // a post without a time stays in the queue. caption_<id> and at_<id> carry edits made on the page.
  r.post('/admin/approvals/bulk', wrap(async (req, res) => {
    if (!agency) return res.status(400).send('Bad request');
    if (req.body.decision !== 'approve-many') return back(res, '/admin/approvals', 'err', NO_DECISION);
    const ids = [...new Set([].concat(req.body.ids || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) return back(res, '/admin/approvals', 'err', 'Пост сонгоогүй байна.');
    if (ids.length > MAX_BULK) return back(res, '/admin/approvals', 'err', `Нэг удаад ${MAX_BULK} хүртэл пост батална.`);
    const by = req.user?.name || 'Эзэмшигч';
    const ok = []; const bad = [];
    for (const id of ids) {
      try {
        const d = await agency.drafts.get(id);
        if (!d || d.status !== 'pending') throw new Error('аль хэдийн шийдэгдсэн');
        const caption = String(req.body[`caption_${id}`] ?? d.caption ?? '').trim();
        if (!caption) throw new Error('текст хоосон');
        const at = req.body[`at_${id}`];
        const scheduleAt = at === undefined ? (d.schedule_at ? new Date(d.schedule_at) : null) : fromLocal(at);
        if (!scheduleAt) throw new Error('цаггүй тул тусад нь батална уу');
        await agency.approvals.approve(id, { caption: caption.slice(0, 5000), scheduleAt, by });
        await log(req, 'draft_approve', `post ${id}`, `scheduled ${t(scheduleAt)}, bulk`);
        ok.push(`#${id} ${t(scheduleAt).slice(5)}`);
      } catch (e) { bad.push(`#${id}: ${e.message}`); }
    }
    const q = new URLSearchParams();
    if (ok.length) q.set('ok', `${ok.length} пост товлогдлоо: ${ok.join(', ')}.`);
    if (bad.length) q.set('err', `${bad.length} пост үлдлээ. ${bad.join('; ').slice(0, 600)}`);
    return res.redirect(303, `/admin/approvals?${q}`);
  }));

  r.post('/admin/approvals/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!agency || !Number.isInteger(id) || id <= 0) return res.status(400).send('Bad id');
    const by = req.user?.name || 'Эзэмшигч';
    try {
      if (!['approve', 'reject'].includes(req.body.decision)) return answer(req, res, '/admin/approvals', 'err', NO_DECISION);
      if (req.body.decision === 'reject') {
        await agency.approvals.reject(id, { by, note: String(req.body.note || '').slice(0, 500) });
        await log(req, 'draft_reject', `post ${id}`, req.body.note || null);
        return answer(req, res, '/admin/approvals', 'ok', `#${id} постыг татгалзлаа.`);
      }
      const caption = String(req.body.caption || '').trim();
      if (!caption) return answer(req, res, '/admin/approvals', 'err', 'Caption хоосон байна.');
      const scheduleAt = fromLocal(req.body.schedule_at);
      await agency.approvals.approve(id, { caption: caption.slice(0, 5000), scheduleAt, by });
      await log(req, 'draft_approve', `post ${id}`, scheduleAt ? `scheduled ${t(scheduleAt)}` : 'now');
      return answer(req, res, '/admin/approvals', 'ok', scheduleAt ? `#${id} пост ${t(scheduleAt)}-д нийтлэгдэхээр хуваарьт орлоо.` : `#${id} пост нийтлэгдлээ.`);
    } catch (e) {
      return answer(req, res, '/admin/approvals', 'err', e.message);
    }
  }));

  // Phone menu: every section in one list.
  r.get('/admin/menu', wrap(async (req, res) => page(res, 'Цэс', '', { active: 'menu', menuPage: true })));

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
    const [saved, lib] = await Promise.all([getIceAnswers(store, cur.id), fileLib()]);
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
        <div class="card"><h3>Сүүлийн чатыг хэн барьж байна</h3>${threads.error ? `<p class="muted">${esc(threads.error)}</p>` : threads.length ? `<div class="tbl rows"><table><tr><th>Харилцагч</th><th>Шинэчлэгдсэн</th><th>Удирдаж буй</th><th></th></tr>
        ${threads.map((th) => `<tr><td>${esc(th.name || '')}</td><td class="muted">${esc(rel(th.updated_time))}</td><td>${owner(th)}</td>
          <td>${th.psid && th.owner_app_id && th.owner_app_id !== String(appId) ? `<form class="inline" method="post" action="/admin/pages/${esc(cur.id)}/take"><input type="hidden" name="psid" value="${esc(th.psid)}"><button class="sec">Бот руу</button></form>` : ''}</td></tr>`).join('')}</table></div>` : empty(icon.chat, 'Чат алга')}</div>
        <div class="card"><h3>Санал болгох асуултууд</h3><p class="muted" style="margin-top:-6px">Шинэ чат нээсэн хүнд харагдана. 4 хүртэл, тус бүр 80 тэмдэгт. Асуултыг хоосон орхивол устна.
          Хариултыг бичвэл хүн тухайн асуултыг дарахад бот яг тэр хариултыг AI-гүйгээр илгээнэ; хоосон бол AI хариулна.</p>
          ${drafts ? '<div class="note" style="margin-bottom:12px">Хариултуудыг мэдлэгийн сангаас ноорог болгон бөглөлөө. Засаад "Хадгалах" дарахад идэвхжинэ.</div>' : ''}
          <form method="post" action="/admin/pages/${esc(cur.id)}/ice" class="stack">${[0, 1, 2, 3].map((i) => `<div class="stack" style="border:1px solid var(--border);border-radius:10px;padding:12px">
            <input name="q${i}" maxlength="80" value="${esc(ice[i] || '')}" placeholder="Асуулт ${i + 1}" aria-label="Асуулт ${i + 1}">
            <textarea name="a${i}" rows="5" maxlength="1000" placeholder="Тогтмол хариулт (хоосон бол AI хариулна)" aria-label="Хариулт ${i + 1}">${esc(answers[i]?.text || '')}</textarea>
            <div class="field"><span>Хариулттай хамт очих хавсралт</span>${attEditor(`att${i}`, answers[i]?.attachments || [], lib)}</div></div>`).join('')}
            <div><button>Хадгалах</button></div></form></div>
      </div></div>`, { active: 'pages' });
  }));

  const pageGuard = async (id) => (await listPages()).find((p) => p.id === id);
  r.post('/admin/pages/:id/ice', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const rows = (await Promise.all([0, 1, 2, 3].map(async (i) => ({ question: String(req.body[`q${i}`] || '').trim(), text: String(req.body[`a${i}`] || '').trim(), attachments: await existingRefs(req.body[`att${i}`]) }))))
      .filter((x) => x.question);
    const qs = rows.map((x) => x.question);
    if (qs.some((q) => q.length > 80)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Асуулт 80 тэмдэгтээс хэтэрсэн байна.');
    if (rows.some((x) => x.text.length > 1000)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Хариулт 1000 тэмдэгтээс хэтэрсэн байна.');
    try { await messenger.setIceBreakers(p.id, qs); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    // The n-th question is sent as payload ICE_n, so answers are saved in the same order.
    await saveIceAnswers(store, p.id, rows);
    await log(req, 'ice_breakers', p.name, qs.join(' | '));
    const n = rows.filter((x) => x.text).length;
    return back(res, `/admin/pages?page=${p.id}`, 'ok', `Асуултуудыг хадгаллаа${n ? `, ${n} тогтмол хариулттай` : ''}.`);
  }));
  r.post('/admin/pages/:id/take', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const psid = String(req.body.psid || '');
    if (!/^\d+$/.test(psid)) return back(res, `/admin/pages?page=${p.id}`, 'err', 'Буруу хүсэлт.');
    try { await messenger.takeThreadControl(p.id, psid); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    await log(req, 'take_thread', p.name, psid);
    return back(res, `/admin/pages?page=${p.id}`, 'ok', 'Чатыг бот руу шилжүүллээ.');
  }));
  r.post('/admin/pages/:id/subscribe', wrap(async (req, res) => {
    const p = await pageGuard(req.params.id); if (!p) return res.status(404).end();
    const feed = !!(brandOf(p.id)?.priceOffer && (await settings?.autoReply())?.comments);
    try { await messenger.subscribePage(p.id, { feed }); } catch (e) { return back(res, `/admin/pages?page=${p.id}`, 'err', e.message); }
    await log(req, 'subscribe_page', p.name);
    return back(res, `/admin/pages?page=${p.id}`, 'ok', 'Холболоо.');
  }));

  return r;
}
