// Boosts: nothing is bought without the owner's press on the very amounts shown, and never twice.
// Meta is a stand-in everywhere here; no request leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
process.env.DATABASE_URL ||= 'postgres://x'; process.env.MCP_SECRET ||= 'test-secret'; process.env.TOKEN_ENC_KEY ||= '0'.repeat(64);
const { createAdminRouter } = await import('../src/admin.js');
const { createBotActions } = await import('../src/bot/actions.js');
const { createSettings } = await import('../src/bot/settings.js');
const { planProblem, monthOf, usd } = await import('../src/agency/boosts.js');
const { buildOffice } = await import('../src/agency/office-data.js');
const { scene, boostSheet } = await import('../src/admin/office/office-scene.js');
const { sampleDeps } = await import('../scripts/preview/sample.js');
const { createAds } = await import('../src/ads.js');
const { startAdsLogin, isAdsLogin, finishAdsLogin } = await import('../src/adslogin.js');

const H = 3600_000; const DAY = 24 * H;
const meta = (s, kind) => s.calls.filter((c) => c[0] === `boost ${kind}`);
const see = (b) => ({ rev: b.rev, budgetCents: b.budget_cents, days: b.days, by: 'Эзэмшигч' });
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test('a plan has to be sane, and a month is the office\'s own', () => {
  const ok = { budgetCents: 1000, days: 5, ageMin: 18, ageMax: 65 };
  assert.equal(planProblem(ok), '');
  for (const bad of [{ budgetCents: 499 }, { budgetCents: NaN }, { budgetCents: 100_001 }, { days: 0 }, { days: 15 }, { days: 1.5 }, { ageMin: 17 }, { ageMin: 40, ageMax: 30 }]) assert.notEqual(planProblem({ ...ok, ...bad }), '', JSON.stringify(bad));
  assert.deepEqual(monthOf('2026-12-31T17:00:00Z', 480).map((d) => d.toISOString()), ['2026-12-31T16:00:00.000Z', '2027-01-31T16:00:00.000Z']);
  assert.deepEqual([usd(1000), usd(1050), usd(null)], ['$10', '$10.50', '$0']);
});

test('an approval starts exactly what was shown, once', async () => {
  const s = sampleDeps({ wait: 20 }); const { boosts } = s.deps.agency;
  const b = await s.boostStore.get(2);
  const two = await Promise.allSettled([boosts.approve(2, see(b)), boosts.approve(2, see(b))]);
  assert.deepEqual(two.map((x) => x.status).sort(), ['fulfilled', 'rejected'], 'pressed twice, started once');
  assert.equal(meta(s, 'create').length, 1); assert.equal(meta(s, 'activate').length, 1);
  const made = meta(s, 'create')[0][1];
  assert.deepEqual([made.postId, made.budgetCents, made.account, made.country, made.ageMin, made.ageMax], ['103_1', 1000, '100200300', 'MN', 18, 65]);
  assert.ok(Math.abs(made.endAt - Date.now() - 5 * DAY) < 5000);
  const r = await s.boostStore.get(2);
  assert.deepEqual([r.status, r.campaign_id, r.ad_id, r.decided_by], ['running', 'c2', 'a2', 'Эзэмшигч']);
  const said = s.calls.filter((c) => c[0] === 'telegram').map((c) => c[1]).join('\n');
  assert.ok(said.includes('#2') && !said.includes('$'), 'the team group hears of it, without amounts');
  await assert.rejects(boosts.approve(2, see(b)), /шийдэгдсэн/);
});

test('a changed amount, length, audience or post needs a new approval', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency; const b = await s.boostStore.get(2);
  await assert.rejects(boosts.approve(2, { ...see(b), budgetCents: 1200 }), /өөрчлөгдсөн/);
  await assert.rejects(boosts.approve(2, { ...see(b), days: 7 }), /өөрчлөгдсөн/);
  await assert.rejects(boosts.approve(2, { ...see(b), rev: NaN }), /өөрчлөгдсөн/);
  await boosts.change(2, { rev: 1, budgetCents: 1000, days: 5, ageMin: 25, ageMax: 65 });
  await assert.rejects(boosts.approve(2, see(b)), /өөрчлөгдсөн/, 'the old page cannot approve the new audience');
  await assert.rejects(boosts.change(2, { rev: 1, budgetCents: 700, days: 5, ageMin: 18, ageMax: 65 }), /өөрчлөгдсөн/);
  s.boostPosts[0].text += ' Шинэ үнэ!';
  await assert.rejects(boosts.approve(2, see(await s.boostStore.get(2))), /Пост саналаас хойш/);
  assert.equal(meta(s, 'create').length, 0);
});

test('limits: off until set, one boost, and the month with what is running', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency; const now = async () => see(await s.boostStore.get(2));
  await boosts.setLimits({ boostCents: 0, monthCents: 0 });
  await assert.rejects(boosts.approve(2, await now()), /хязгаар тавиагүй/);
  await boosts.setLimits({ boostCents: 900, monthCents: 4000 });
  await assert.rejects(boosts.approve(2, await now()), /нэг бүүстийн хязгаар \$9/);
  await boosts.setLimits({ boostCents: 1500, monthCents: 1900 }); // $10 is running already
  await assert.rejects(boosts.approve(2, await now()), /Сарын хязгаар \$19/);
  for (const bad of [{ boostCents: 2000, monthCents: 1000 }, { boostCents: NaN, monthCents: 1000 }, { boostCents: 1000, monthCents: 100_100 }, { boostCents: 0, monthCents: 1000 }]) await assert.rejects(boosts.setLimits(bad));
  assert.equal(meta(s, 'create').length, 0);
  await boosts.setLimits({ boostCents: 1500, monthCents: 2000 });
  await boosts.approve(2, await now());
  assert.equal(meta(s, 'activate').length, 1);
});

test('no connection, an expiring one or a blocked ad account: nothing starts', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency; const v = see(await s.boostStore.get(2));
  const link = await s.deps.store.getSetting('ads_link');
  await s.deps.store.setSetting('ads_link', { ...link, expiresAt: Date.now() + 3 * DAY });
  await assert.rejects(boosts.approve(2, v), /дуусахаас өмнө/);
  await s.deps.store.setSetting('ads_link', { ...link, account: null });
  await assert.rejects(boosts.approve(2, v), /данс сонгоогүй/);
  await s.deps.store.setSetting('ads_link', {});
  await assert.rejects(boosts.approve(2, v), /холбогдоогүй/);
  await s.deps.store.setSetting('ads_link', link);
  s.ads.account = async (_, id) => ({ id, currency: 'USD', status: 2 });
  await assert.rejects(boosts.approve(2, v), /идэвхгүй/);
  s.ads.account = async (_, id) => ({ id, currency: 'MNT', status: 1 });
  await assert.rejects(boosts.approve(2, v), /валют/);
  assert.equal((await s.boostStore.get(2)).status, 'pending', 'still there to approve later');
  assert.equal(meta(s, 'create').length, 0);
});

test('Meta refuses halfway: the paused campaign is removed and nothing runs', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency;
  s.ads.create = async (_, b, on) => { await on('c2'); throw new Error('Энэ постыг зарлах боломжгүй'); };
  await assert.rejects(boosts.approve(2, see(await s.boostStore.get(2))), /эхлээгүй, мөнгө зарцуулаагүй/);
  assert.deepEqual(meta(s, 'remove'), [['boost remove', 'c2']]); assert.equal(meta(s, 'activate').length, 0);
  assert.equal((await s.boostStore.get(2)).status, 'failed');
  assert.equal(await s.boostStore.monthSum(), 1000, 'only the running one counts');
});

test('a lost answer to the start counts as running until Meta says otherwise, and can be stopped', async () => {
  const start = async (after) => { const s = sampleDeps(); s.ads.activate = async () => { throw new Error('timeout'); }; s.ads.campaignStatus = async () => after(); return s; };
  const down = () => { throw new Error('down'); };
  let s = await start(down);
  await assert.rejects(s.deps.agency.boosts.approve(2, see(await s.boostStore.get(2))), /тодорхойгүй/);
  assert.equal((await s.boostStore.get(2)).status, 'unknown');
  assert.equal(await s.boostStore.monthSum(), 2000, 'its whole budget is kept back');
  await s.deps.agency.boosts.stop(2);
  assert.deepEqual(meta(s, 'pause'), [['boost pause', 'c2']]);

  s = await start(() => 'ACTIVE'); // it did start
  assert.equal((await s.deps.agency.boosts.approve(2, see(await s.boostStore.get(2)))).status, 'running');
  s = await start(() => 'PAUSED'); // it did not
  await assert.rejects(s.deps.agency.boosts.approve(2, see(await s.boostStore.get(2))), /эхлээгүй/);
  assert.equal((await s.boostStore.get(2)).status, 'failed');
  s = await start(() => 'PAUSED'); s.ads.remove = async () => down(); // did not, but could not be removed either: keep watching it
  await quiet(() => assert.rejects(s.deps.agency.boosts.approve(2, see(s.boostStore.rows.find((r) => r.id === 2)))));
  assert.equal((await s.boostStore.get(2)).status, 'unknown');
});

test('stop: says so only when Meta stopped it', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency;
  s.ads.pause = async () => { throw new Error('down'); };
  await assert.rejects(boosts.stop(1), /Зогсоож чадсангүй/);
  assert.equal((await s.boostStore.get(1)).status, 'running');
  s.ads.pause = async () => {};
  const b = await boosts.stop(1);
  assert.deepEqual([b.status, b.spend_cents, b.chats], ['stopped', 412, 5]);
  await assert.rejects(boosts.stop(1), /явж байхгүй/); await assert.rejects(boosts.stop(2), /явж байхгүй/);
  assert.equal(await s.boostStore.monthSum(), 412, 'a stopped boost counts what it spent');
});

test('following: spend, the end, one switched off in Ads Manager, a crash while starting', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency; const row = s.boostStore.rows.find((r) => r.id === 1);
  await boosts.sync(); assert.deepEqual([row.status, row.spend_cents, row.reach], ['running', 412, 640]);
  s.ads.campaignStatus = async () => 'PAUSED';
  await boosts.sync(); assert.equal(row.status, 'stopped');
  Object.assign(row, { status: 'running', end_at: new Date(Date.now() - H) }); s.ads.campaignStatus = async () => 'ACTIVE';
  await boosts.sync(); assert.equal(row.status, 'finished');
  Object.assign(row, { status: 'running' }); await s.deps.store.setSetting('ads_link', {});
  await boosts.sync(); assert.equal(row.status, 'finished', 'Meta ends it on its day even when our login is gone');

  const c = sampleDeps(); const r = c.boostStore.rows.find((x) => x.id === 2); c.ads.campaignStatus = async () => 'PAUSED';
  Object.assign(r, { status: 'starting', campaign_id: 'c2', end_at: new Date(Date.now() + DAY), updated_at: new Date() });
  await c.deps.agency.boosts.sync(); assert.equal(r.status, 'starting', 'an approval in progress is left alone');
  r.updated_at = new Date(Date.now() - H);
  await c.deps.agency.boosts.sync(); assert.equal(r.status, 'failed'); assert.equal(meta(c, 'activate').length, 0, 'following never starts anything');
});

test('agents only propose', async () => {
  const s = sampleDeps(); const { boosts } = s.deps.agency;
  const b = await boosts.suggest();
  assert.deepEqual([b.status, b.proposed_by, b.budget_cents], ['pending', 'analyst', 1000]);
  assert.notEqual(b.post_id, '103_1', 'not a post that already has a proposal');
  await assert.rejects(boosts.propose({ pageId: '103', postId: b.post_id, budgetCents: 1000, days: 5, by: 'analyst' }), /аль хэдийн/);
  await assert.rejects(boosts.propose({ pageId: '999', postId: 'x', budgetCents: 1000, days: 5, by: 'analyst' }), /Chipmo, Entry/);
  s.boostPosts[1].published = false;
  s.boostPosts[1].id = '103_22';
  await assert.rejects(boosts.propose({ pageId: '103', postId: '103_22', budgetCents: 1000, days: 5, by: 'analyst' }), /Нийтлэгдээгүй/);
  assert.equal(await boosts.weekly(), null, 'no weekly proposal while one waits');
  assert.equal(meta(s, 'create').length + meta(s, 'activate').length, 0);
});

test('what Meta is sent: a lifetime budget with an end, all inside a paused campaign, started by the last call alone', async () => {
  const sent = [];
  const ads = createAds({ version: 'v26.0', fetchImpl: async (url, o) => { sent.push({ url, method: o.method, auth: o.headers.Authorization, body: o.body ? Object.fromEntries(o.body) : null }); return { ok: true, status: 200, json: async () => ({ id: `id${sent.length}` }) }; } });
  const endAt = new Date('2027-01-10T12:00:00Z'); let early = null;
  const made = await ads.create('TOKEN', { id: 7, account: '55', pageId: '103', postId: '103_1', goal: 'messages', budgetCents: 1000, endAt, country: 'MN', ageMin: 25, ageMax: 55 }, async (c) => { early = [c, sent.length]; });
  assert.deepEqual(early, ['id1', 1], 'the campaign is known before anything else is made');
  assert.deepEqual(made, { campaignId: 'id1', adsetId: 'id2', adId: 'id4' });
  assert.deepEqual(sent.map((x) => x.url.split('/v26.0/')[1]), ['act_55/campaigns', 'act_55/adsets', 'act_55/adcreatives', 'act_55/ads']);
  const [c, a, k] = sent.map((x) => x.body);
  assert.deepEqual([c.status, c.objective, c.special_ad_categories, c.is_adset_budget_sharing_enabled], ['PAUSED', 'OUTCOME_ENGAGEMENT', '[]', 'false']);
  assert.deepEqual([a.lifetime_budget, a.daily_budget, a.end_time, a.campaign_id, a.destination_type, a.optimization_goal], ['1000', undefined, String(endAt / 1000), 'id1', 'MESSENGER', 'CONVERSATIONS']);
  assert.deepEqual(JSON.parse(a.targeting), { geo_locations: { countries: ['MN'] }, age_min: 25, age_max: 55, targeting_automation: { advantage_audience: 0 } });
  assert.equal(k.object_story_id, '103_1');
  await ads.activate('TOKEN', 'id1');
  assert.deepEqual([sent[4].url.split('/v26.0/')[1], sent[4].body], ['id1', { status: 'ACTIVE' }]);
  assert.ok(sent.every((x) => x.auth === 'Bearer TOKEN' && !x.url.includes('TOKEN') && !JSON.stringify(x.body).includes('TOKEN')));
  await ads.tryOut('TOKEN', '55'); assert.equal(sent[5].body.execution_options, '["validate_only"]');
  const r = createAds({ version: 'v26.0', fetchImpl: async (u) => ({ ok: true, status: 200, json: async () => (u.includes('insights') ? { data: [{ spend: '3.27', reach: '812', actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '6' }] }] } : { effective_status: 'ACTIVE' }) }) });
  assert.deepEqual(await r.results('T', { campaignId: 'c', adId: 'a' }), { spendCents: 327, reach: 812, chats: 6, delivery: 'ACTIVE' });
  const no = createAds({ version: 'v26.0', fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Invalid parameter', error_user_msg: 'Энэ постыг зарлах боломжгүй', code: 100 } }) }) });
  await assert.rejects(no.activate('T', 'c'), /зарлах боломжгүй/);
});

async function start(change = () => {}) {
  const s = sampleDeps(); change(s);
  const app = express();
  app.use(createAdminRouter({ ...s.deps, actions: createBotActions({ store: s.deps.store, messenger: s.deps.messenger, pauseHours: 24 }), settings: createSettings({ store: s.deps.store, env: {} }) }));
  const server = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = (uid, age) => { const p = `${Date.now() + 8 * H}.${Date.now() - age}.${uid}`; return `admin_session=${p}.${crypto.createHmac('sha256', 'k'.repeat(32)).update(`admin:${p}${uid ? '' : ':sample-only'}`).digest('base64url')}`; };
  const get = (p, uid = 0) => fetch(base + p, { redirect: 'manual', headers: { cookie: cookie(uid, 0) } });
  const post = (p, body, { uid = 0, age = 0, origin = base, signed = true } = {}) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin, ...(signed ? { cookie: cookie(uid, age) } : {}) }, body: new URLSearchParams(body).toString() });
  return { ...s, server, get, post };
}

test('dashboard: only the signed-in owner, only with the amounts shown', async () => {
  const t = await start();
  try {
    const go = { rev: 1, cents: 1000, days: 5 }; const at = '/admin/office/boosts/2/approve';
    assert.equal((await t.post(at, go, { uid: 1 })).status, 403, 'staff cannot');
    assert.equal((await t.post(at, go, { signed: false })).status, 303, 'login needed');
    assert.equal((await t.post(at, go, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await t.get(at)).status, 404, 'a link cannot start one');
    for (const bad of [{}, { ...go, cents: 1100 }, { ...go, cents: '1000.5' }, { ...go, days: 6 }, { ...go, rev: 2 }]) assert.equal((await (await t.post(at, bad)).json()).ok, false, JSON.stringify(bad));
    assert.equal(meta(t, 'create').length, 0);
    const ok = await (await t.post(at, go)).json();
    assert.equal(ok.ok, true); assert.match(ok.message, /\$10 хүртэл, 5 хоног/);
    assert.equal((await (await t.post(at, go)).json()).ok, false); assert.equal(meta(t, 'activate').length, 1);
    assert.ok(t.calls.some((c) => c[0] === 'audit' && c[1] === 'boost_start'));
    assert.equal((await (await t.post('/admin/office/boosts/2/stop', { go: 1 })).json()).ok, true);
    assert.equal((await t.post('/admin/office/boosts/1/stop', { go: 1 }, { uid: 1 })).status, 403);
  } finally { t.server.close(); }
});

test('dashboard: limits need a recent login; the settings page never shows the token', async () => {
  const t = await start();
  try {
    const old = await t.post('/admin/boosts/limits', { boost: '500', month: '1000' }, { age: 13 * H });
    assert.match(old.headers.get('location'), /login\?again=1/);
    assert.equal((await t.deps.store.getSetting('boost_limits')).boostCents, 1500);
    assert.match((await t.post('/admin/boosts/limits', { boost: '12,50', month: '60' })).headers.get('location'), /ok=/);
    assert.deepEqual(await t.deps.store.getSetting('boost_limits'), { boostCents: 1250, monthCents: 6000 });
    for (const bad of [{ boost: '-5', month: '60' }, { boost: '1e3', month: '2000' }, { boost: '20' }]) assert.match((await t.post('/admin/boosts/limits', bad)).headers.get('location'), /err=/);
    const html = await (await t.get('/admin/boosts')).text();
    assert.ok(html.includes('$60') && !html.includes('sample-token'));
    assert.equal((await t.get('/admin/boosts', 1)).status, 403);
    const c = await t.post('/admin/boosts/connect', {}); assert.match(c.headers.get('set-cookie'), /ads_state=/); assert.match(c.headers.get('location'), /^https:\/\/www\.facebook\.com\//);
    assert.match((await t.post('/admin/boosts/disconnect', {})).headers.get('location'), /err=/, 'not while one runs');
  } finally { t.server.close(); }
});

test('office: the owner sees it all before paying, staff see nothing of it, and text is escaped', async () => {
  const s = sampleDeps(); const build = (owner) => buildOffice({ ...s.deps, owner });
  s.boostStore.rows.find((r) => r.id === 2).post_text = '<img src=x onerror=alert(1)>';
  const d = await build(true);
  assert.equal(d.agents.find((a) => a.key === 'analyst').pose, 'hand');
  const html = boostSheet(d);
  for (const x of ['Chipmo', '$10', '5 хоног', 'Messenger-ээр бичүүлэх', 'Монгол, 18-65+', 'data-cents="1000"', '$3.20', 'Зогсоох']) assert.ok(html.includes(x), x);
  assert.ok(!(html + scene(d)).includes('<img src=x')); assert.ok(!JSON.stringify(d).includes('sample-token'));
  const staff = await build(false);
  assert.equal(staff.boosts, null); assert.ok(!scene(staff).includes('data-a="boosts"')); assert.equal(boostSheet(staff), '');
  await s.deps.agency.boosts.setLimits({ boostCents: 0, monthCents: 0 });
  assert.match(boostSheet(await build(true)), /data-v="sure" disabled/, 'no limits, no approve button');
});

test('login for ads: bound to the browser it started in, and refused without the permissions', async () => {
  const { url, cookie } = startAdsLogin({ appId: '1', version: 'v24.0', redirectUri: 'https://x.example/auth/callback' });
  const q = new URL(url).searchParams; const state = q.get('state');
  assert.match(q.get('scope'), /ads_management/); assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
  const req = (o = {}) => ({ headers: { cookie: cookie.split(';')[0] }, query: { state, code: 'c', ...o } });
  assert.equal(isAdsLogin(req()), true); assert.equal(isAdsLogin(req({ state: 'other' })), false); assert.equal(isAdsLogin({ headers: {}, query: { state: '' } }), false);
  const finish = async (r, connect) => { const out = { h: {} }; await finishAdsLogin(r, { setHeader(k, v) { out.h[k] = v; }, send(b) { out.body = b; } }, { exchange: async () => ({ access_token: 's' }), longLived: async () => ({ access_token: 'LONG', expires_in: 5184000 }), me: async () => ({ name: 'Эзэмшигч' }), connect }); return out; };
  const s = sampleDeps(); const { boosts } = s.deps.agency;
  assert.match((await finish(req(), boosts.connect)).body, /\/admin\/boosts\?ok=/);
  const link = await s.deps.store.getSetting('ads_link'); assert.equal(link.token, 'LONG'); assert.equal(link.account.id, '100200300', 'the chosen account stays');
  s.ads.permissions = async () => ['pages_show_list'];
  const bad = await quiet(() => finish(req(), boosts.connect));
  assert.match(bad.body, /\?err=/); assert.ok(!bad.body.includes('LONG'));
  assert.match((await quiet(() => finish(req({ error: 'access_denied' }), boosts.connect))).body, /\?err=/);
});
