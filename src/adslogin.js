// The owner's Facebook login for ads. Apart from the login that connects Pages: it asks for other permissions,
// so if Meta does not grant them the Pages and the Messenger bot go on as before. It starts from the owner's
// settings page and comes back to the address the app already has registered (/auth/callback); the cookie says
// which of the two logins this is, and ties the answer to the browser it was started in.
import { ADS_SCOPES } from './ads.js';
import { signState, verifyState, safeEqual } from './crypto.js';

const COOKIE = 'ads_state';
const cookie = (v, age) => `${COOKIE}=${v}; Path=/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const held = (req) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || '';

/** Where to send the owner, and the cookie to set on the way. */
export function startAdsLogin({ appId, version, redirectUri }) {
  const state = signState();
  const q = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, state, response_type: 'code', auth_type: 'rerequest', scope: ADS_SCOPES.join(',') });
  return { url: `https://www.facebook.com/${version}/dialog/oauth?${q}`, cookie: cookie(state, 600) };
}

export const isAdsLogin = (req) => !!held(req) && safeEqual(held(req), req.query.state || '');

/** Answers Facebook's redirect. deps: { exchange(code), longLived(token), me(token), connect({ token, expiresIn, name }) } */
export async function finishAdsLogin(req, res, { exchange, longLived, me, connect }) {
  let q;
  try {
    if (req.query.error) throw new Error('Facebook дээр зөвшөөрөл өгөөгүй тул холбогдсонгүй.');
    if (!verifyState(req.query.state)) throw new Error('Нэвтрэх хугацаа дууссан. Дахин оролдоно уу.');
    const long = await longLived((await exchange(String(req.query.code))).access_token);
    const who = await me(long.access_token);
    const accounts = await connect({ token: long.access_token, expiresIn: long.expires_in, name: who.name });
    q = { ok: accounts.length ? 'Meta-гийн зарын эрх холбогдлоо. Одоо зарын дансаа сонгоно уу.' : 'Холбогдсон ч танд зарын данс харагдсангүй.' };
  } catch (e) {
    console.error('[ads login]', e.message);
    q = { err: e.message };
  }
  // Facebook sends the browser here from its own site; the dashboard's cookie is sent only on a step made from ours.
  const to = `/admin/boosts?${new URLSearchParams(q)}`.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  res.setHeader('Set-Cookie', cookie('', 0));
  res.setHeader('Cache-Control', 'no-store');
  res.send(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><p><a href="${to}">Үргэлжлүүлэх</a></p>`);
}
