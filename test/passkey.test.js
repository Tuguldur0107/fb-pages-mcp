// The owner's passkey login, with a software authenticator in place of Face ID. The page's own script runs here too.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import express from 'express';
import { createAdminRouter } from '../src/admin.js';
import { layout } from '../src/admin/ui.js';
import { createPasskeys } from '../src/admin/passkey.js';
import { createBotActions } from '../src/bot/actions.js';
import { createSettings } from '../src/bot/settings.js';
import { sampleDeps } from '../scripts/preview/sample.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.4 Mobile/15E148 Safari/604.1';
const b64 = (b) => Buffer.from(b).toString('base64url');
const sha = (b) => crypto.createHash('sha256').update(b).digest();

// What a phone does: keeps the private key, signs "who asked, which site, was the person verified".
function authenticator({ flags = 0x45, rsa = false } = {}) {
  const { publicKey, privateKey } = rsa ? crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }) : crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = crypto.randomBytes(20); let count = 0;
  const client = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const auth = (origin, f, rest = Buffer.alloc(0)) => { const c = Buffer.alloc(4); c.writeUInt32BE(count); return Buffer.concat([sha(new URL(origin).hostname), Buffer.from([f]), c, rest]); };
  return {
    id: b64(id),
    setCount(n) { count = n; },
    create(challenge, origin) {
      const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
      return { id: b64(id), clientDataJSON: b64(client('webauthn.create', challenge, origin)), authData: b64(auth(origin, flags, Buffer.concat([Buffer.alloc(16), len, id, Buffer.alloc(20)]))), publicKey: b64(publicKey.export({ format: 'der', type: 'spki' })), alg: rsa ? -257 : -7 };
    },
    get(challenge, origin, { site = origin, type = 'webauthn.get', f = flags & 0x3f } = {}) {
      const c = client(type, challenge, origin); const a = auth(site, f);
      return { id: b64(id), clientDataJSON: b64(c), authData: b64(a), signature: b64(crypto.sign('sha256', Buffer.concat([a, sha(c)]), privateKey)) };
    },
  };
}

async function start() {
  const s = sampleDeps();
  const audits = []; const audit = s.deps.store.audit; s.deps.store.audit = async (e) => { audits.push(e); return audit?.call(s.deps.store, e); };
  const app = express();
  app.use(createAdminRouter({ ...s.deps, actions: createBotActions({ store: s.deps.store, messenger: s.deps.messenger, pauseHours: 24 }), settings: createSettings({ store: s.deps.store, env: {} }) }));
  const server = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const base = `http://localhost:${server.address().port}`;
  const get = (p, cookie, headers = {}) => fetch(base + p, { redirect: 'manual', headers: { 'user-agent': IPHONE, ...(cookie ? { cookie } : {}), ...headers } });
  const post = (p, body, cookie, headers = {}) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'user-agent': IPHONE, 'content-type': 'application/x-www-form-urlencoded', origin: base, ...(cookie ? { cookie } : {}), ...headers }, body: new URLSearchParams(body).toString() });
  const session = (r) => r.headers.get('set-cookie')?.split(';')[0];
  const login = async (body = {}) => session(await post('/admin/login', { secret: 'sample-only', ...body }));
  const to = (r) => decodeURIComponent((r.headers.get('location') || '').replace(/\+/g, ' '));
  const challengeIn = async (r) => (await r.text()).match(/"challenge":"([\w-]+)"/)?.[1];
  const addKey = async (cookie, a = authenticator()) => { const c = await challengeIn(await get('/admin/passkey', cookie)); const r = await post('/admin/passkey/add', { data: JSON.stringify(a.create(c, base)) }, cookie); return { a, r }; };
  return { ...s, audits, server, base, get, post, session, login, to, challengeIn, addKey };
}
const at = (now, fn) => { const real = Date.now; Date.now = () => now; return Promise.resolve(fn()).finally(() => { Date.now = real; }); };

test('login page: a device that is already logged in goes on instead of asking again', async () => {
  const t = await start();
  try {
    const c = await t.login();
    assert.equal(t.to(await t.get('/admin/login?next=%2Fadmin%2Fapprovals', c)), '/admin/approvals');
    assert.equal(t.to(await t.get('/admin/login', c)), '/admin');
    assert.equal(t.to(await t.get('/admin/login?next=https%3A%2F%2Fevil.example', c)), '/admin');
    for (const q of ['again=1', 'err=1', 'fb=pending']) assert.equal((await t.get(`/admin/login?${q}`, c)).status, 200, `${q} still shows the form`);
    assert.equal((await t.get('/admin/login', 'admin_session=1.1.0.forged')).status, 200, 'a forged or old cookie gets the form');

    // Safari on a phone: a link from another app arrives without the cookie, then the page opens itself with it.
    for (const site of ['none', 'cross-site']) {
      const first = await t.get('/admin/approvals', null, { 'sec-fetch-site': site });
      assert.equal(first.status, 200); assert.match(await first.text(), /http-equiv="refresh" content="0;url=\/admin\/approvals"/);
      assert.match(await (await t.get('/admin/login?next=%2Fadmin%2Fapprovals', null, { 'sec-fetch-site': site })).text(), /content="0;url=\/admin\/approvals"/);
    }
    // No cookie on the second try either: a real login, no endless loop.
    const second = await t.get('/admin/approvals', null, { 'sec-fetch-site': 'same-origin' });
    assert.equal(t.to(second), '/admin/login?next=/admin/approvals');
    assert.match(await (await t.get(second.headers.get('location'), null, { 'sec-fetch-site': 'same-origin' })).text(), /name="secret"/);
  } finally { t.server.close(); }
});

test('owner name: "owner" or empty, so phones can save the login; nobody else can take the name', async () => {
  const t = await start();
  try {
    for (const username of ['', 'owner', ' Owner ']) assert.ok(await t.login({ username }), `"${username}"`);
    assert.equal(t.to(await t.post('/admin/login', { username: 'owner', secret: 'wrong' })), '/admin/login?err=1');
    const c = await t.login();
    assert.match(t.to(await t.post('/admin/users', { name: 'X', username: 'Owner', password: 'long-enough-1' }, c)), /err=Энэ нэрийг/);

    // the page's script fills the empty name in when the form is sent
    const html = await (await t.get('/admin/login')).text();
    const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes("getElementById('login')"));
    const f = { elements: { username: { value: '' }, pk: { value: '' } }, addEventListener(_, fn) { this.send = fn; } };
    const PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
    const ctx = vm.createContext({ document: { getElementById: () => f }, PublicKeyCredential }); ctx.window = ctx;
    vm.runInContext(code, ctx); await new Promise((r) => setImmediate(r));
    f.send(); assert.deepEqual([f.elements.username.value, f.elements.pk.value], ['owner', '1']);
    f.elements.username.value = 'sukhbat'; f.send(); assert.equal(f.elements.username.value, 'sukhbat', 'staff names stay');
  } finally { t.server.close(); }
});

test('passkey: offered once after the password, then one press logs in and counts as a fresh login', async () => {
  const t = await start();
  try {
    assert.ok(!(await (await t.get('/admin/login')).text()).includes('<button type="button" data-passkey'), 'no button before one is set up');
    assert.equal(t.to(await t.post('/admin/login', { secret: 'sample-only', next: '/admin/approvals' })), '/admin/approvals', 'no offer on a device without one');
    const r = await t.post('/admin/login', { secret: 'sample-only', pk: '1', next: '/admin/approvals' });
    assert.equal(t.to(r), '/admin/passkey?offer=1&next=/admin/approvals');
    const c = t.session(r);
    const offer = await (await t.get(r.headers.get('location'), c)).text();
    assert.ok(offer.includes('Face ID тохируулах') && offer.includes('Дараа'));
    const a = authenticator();
    const add = await t.post('/admin/passkey/add', { data: JSON.stringify(a.create(offer.match(/"challenge":"([\w-]+)"/)[1], t.base)), next: '/admin/approvals' }, c);
    assert.equal(t.to(add), '/admin/approvals');

    assert.equal(t.to(await t.post('/admin/login', { secret: 'sample-only', pk: '1' })), '/admin', 'this kind of device has one: no more offers');
    const mac = await t.post('/admin/login', { secret: 'sample-only', pk: '1' }, null, { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' });
    assert.match(t.to(mac), /offer=1/);
    const later = await t.post('/admin/passkey/later', { next: '/admin/leads' }, t.session(mac));
    assert.equal(t.to(later), '/admin/leads');
    assert.equal(t.to(await t.post('/admin/login', { secret: 'sample-only', pk: '1' }, t.session(later), { 'user-agent': 'Macintosh' })), '/admin', '"later" is remembered');

    const page = await t.get('/admin/login?next=%2Fadmin%2Fapprovals');
    const html = await page.text();
    assert.ok(html.includes('Face ID-гаар нэвтрэх') && !html.includes(a.id), 'the page does not tell strangers which passkeys exist');
    const ch = html.match(/"challenge":"([\w-]+)"/)[1];
    const ok = await t.post('/admin/login/passkey', { data: JSON.stringify(a.get(ch, t.base)), next: '/admin/approvals' });
    assert.equal(t.to(ok), '/admin/approvals');
    assert.match(ok.headers.get('set-cookie'), /^admin_session=.*HttpOnly; Secure; SameSite=Strict; Max-Age=2592000/);
    const s = t.session(ok);
    assert.equal((await t.get('/admin/approvals', s)).status, 200);
    assert.deepEqual(t.audits.slice(-1).map((x) => [x.userId, x.action, x.detail]), [[0, 'login', 'passkey, iPhone']]);
    assert.doesNotMatch(t.to(await t.post('/admin/users', { name: '' }, s)), /again=1/, 'fresh for the sensitive changes');
    await at(Date.now() + 13 * 3600_000, async () => assert.match(t.to(await t.post('/admin/users', { name: '' }, s)), /again=1/, 'and asked again after 12 hours'));
  } finally { t.server.close(); }
});

test('passkey: everything that does not add up is refused', async () => {
  const t = await start();
  try {
    const c = await t.login();
    const { a, r } = await t.addKey(c);
    assert.match(t.to(r), /ok=/);
    const ch = async () => t.challengeIn(await t.get('/admin/login'));
    let ip = 0; // failures count towards the login limit, so each try here comes from another address
    const refused = async (d, why) => { const x = await t.post('/admin/login/passkey', { data: typeof d === 'string' ? d : JSON.stringify(d) }); ip++; assert.match(t.to(x), /err=(pk|locked)/, why); assert.equal(x.headers.get('set-cookie'), null, why); if (ip % 9 === 0) await t.post('/admin/login', { secret: 'sample-only' }); };

    const good = a.get(await ch(), t.base);
    assert.equal(t.to(await t.post('/admin/login/passkey', { data: JSON.stringify(good) })), '/admin');
    await refused(good, 'the same answer twice');
    await refused(a.get(await ch(), 'https://evil.example'), 'another site');
    await refused(a.get(await ch(), t.base, { site: 'https://evil.example' }), 'signed for another site');
    await refused(a.get(await ch(), t.base, { f: 1 }), 'the person was not verified');
    await refused(a.get(await ch(), t.base, { type: 'webauthn.create' }), 'another ceremony');
    await refused(a.get(await t.challengeIn(await t.get('/admin/passkey', c)), t.base), 'a challenge made for adding');
    await refused(a.get(b64(crypto.randomBytes(54)), t.base), 'a challenge we did not make');
    await refused({ ...a.get(await ch(), t.base), signature: b64(crypto.randomBytes(70)) }, 'a made-up signature');
    await refused({ ...authenticator().get(await ch(), t.base), id: a.id }, 'another key under a known id');
    await refused(authenticator().get(await ch(), t.base), 'an unknown passkey');
    for (const junk of ['', '{', 'null', '[]', '{"id":5}']) await refused(junk, `junk ${junk}`);
    const old = await ch();
    await at(Date.now() + 31 * 60_000, () => refused(a.get(old, t.base), 'an old page'));
    a.setCount(5); assert.equal(t.to(await t.post('/admin/login/passkey', { data: JSON.stringify(a.get(await ch(), t.base)) })), '/admin');
    a.setCount(4); await refused(a.get(await ch(), t.base), 'a copied key');

    for (let i = 0; i < 10; i++) await t.post('/admin/login/passkey', { data: '{}' });
    a.setCount(9);
    assert.match(t.to(await t.post('/admin/login/passkey', { data: JSON.stringify(a.get(await ch(), t.base)) })), /err=locked/, 'the login limit covers passkeys');
  } finally { t.server.close(); }
});

test('passkey: adding and removing is the owner\'s, needs a recent login, and a new secret ends them all', async () => {
  const t = await start();
  try {
    const c = await t.login();
    for (const p of ['add', 'remove']) {
      assert.match(t.to(await t.post(`/admin/passkey/${p}`, {})), /^\/admin\/login/, 'not without a login');
      await at(Date.now() + 13 * 3600_000, async () => assert.match(t.to(await t.post(`/admin/passkey/${p}`, {}, c)), /again=1/, 'not on an old login'));
      assert.equal((await t.post(`/admin/passkey/${p}`, {}, c, { origin: 'https://evil.example' })).status, 403);
    }
    const weak = await t.addKey(c, authenticator({ flags: 0x41 })); assert.match(t.to(weak.r), /err=/, 'no person verified');
    const { a } = await t.addKey(c, authenticator({ rsa: true }));
    const html = await (await t.get('/admin/passkey', c)).text();
    assert.ok(html.includes(`value="${a.id}"`) && html.includes('iPhone'));
    assert.match(t.to((await t.addKey(c, a)).r), /err=/, 'the same one twice');

    const ch = await t.challengeIn(await t.get('/admin/login'));
    const same = { store: t.deps.store, sessionKey: t.deps.sessionKey };
    assert.equal((await createPasskeys({ ...same, secret: 'sample-only' }).list()).length, 1);
    const renewed = createPasskeys({ ...same, secret: 'new-secret' });
    assert.deepEqual(await renewed.list(), []);
    assert.equal(await renewed.verify(JSON.stringify(a.get(ch, t.base)), { origin: t.base }), null, 'a new MCP_SECRET ends old passkeys');

    assert.match(t.to(await t.post('/admin/passkey/remove', { id: 'nope' }, c)), /err=/);
    assert.match(t.to(await t.post('/admin/passkey/remove', { id: a.id }, c)), /ok=/);
    assert.equal(t.to(await t.post('/admin/login/passkey', { data: JSON.stringify(a.get(ch, t.base)) })), '/admin/login?err=pk');

    assert.ok(layout('x', '', { user: { id: 0, role: 'owner' } }).includes('/admin/passkey'));
    for (const user of [{ id: 3, role: 'owner' }, { id: 4, role: 'staff' }, null]) assert.ok(!layout('x', '', { user }).includes('/admin/passkey'));
  } finally { t.server.close(); }
});

test('passkey: the page script asks the device and sends what the server accepts', async () => {
  const t = await start();
  try {
    const c = await t.login(); const a = authenticator();
    // runs the script of a page with a stand-in for the browser; resolves with the data of the form it sends
    const press = async (html, fail) => {
      const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes("'[data-passkey]'"));
      const msg = { textContent: '' }; const asked = []; let click; let send; const sent = new Promise((r) => { send = r; });
      const form = { elements: { data: { value: '' } }, querySelector: () => msg, submit() { send(this.elements.data.value); } };
      const button = { form, disabled: false, addEventListener: (_, fn) => { click = fn; } };
      const buf = (s) => new Uint8Array(Buffer.from(s, 'base64url')).buffer;
      const answer = (kind) => async ({ publicKey: o }) => {
        asked.push(o); if (fail) throw Object.assign(new Error('x'), { name: fail });
        const d = a[kind](b64(o.challenge), t.base);
        return { rawId: buf(d.id), response: { clientDataJSON: buf(d.clientDataJSON), authenticatorData: buf(d.authData), signature: d.signature && buf(d.signature), getAuthenticatorData: () => buf(d.authData), getPublicKey: () => buf(d.publicKey), getPublicKeyAlgorithm: () => d.alg } };
      };
      const ctx = vm.createContext({ document: { querySelector: (q) => (q === '[data-passkey]' ? button : null) }, navigator: { credentials: { get: answer('get'), create: answer('create') } }, PublicKeyCredential: {}, atob, btoa, Uint8Array });
      ctx.window = ctx; vm.runInContext(code, ctx); click();
      const data = await Promise.race([sent, new Promise((r) => setTimeout(r, 50))]);
      return { data, asked: asked[0], msg: msg.textContent, disabled: button.disabled };
    };
    const made = await press(await (await t.get('/admin/passkey', c)).text());
    assert.equal(made.asked.authenticatorSelection.userVerification, 'required');
    assert.match(t.to(await t.post('/admin/passkey/add', { data: made.data }, c)), /ok=/);
    const back = await press(await (await t.get('/admin/login')).text());
    assert.equal(back.asked.allowCredentials, undefined);
    assert.equal(t.to(await t.post('/admin/login/passkey', { data: back.data })), '/admin');
    const off = await press(await (await t.get('/admin/login')).text(), 'NotAllowedError');
    assert.deepEqual([off.data, off.disabled], [undefined, false]); assert.match(off.msg, /нууц үгээр/);
    assert.match((await press(await (await t.get('/admin/passkey', c)).text(), 'InvalidStateError')).msg, /аль хэдийн/);
  } finally { t.server.close(); }
});
