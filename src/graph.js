import { config } from './config.js';

const GRAPH = () => `https://graph.facebook.com/${config.graphVersion}`;
const GRAPH_VIDEO = () => `https://graph-video.facebook.com/${config.graphVersion}`;

export class GraphError extends Error {
  constructor(err, status) {
    super(err?.error_user_msg || err?.message || `Graph API error (HTTP ${status})`);
    this.status = status;
    this.code = err?.code;
    this.subcode = err?.error_subcode;
    this.fbtrace = err?.fbtrace_id;
  }
}

function toForm(params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return body;
}

async function handle(res) {
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok || data.error) throw new GraphError(data.error, res.status);
  return data;
}

export async function gget(path, token, params = {}) {
  const qs = toForm({ ...params, access_token: token });
  return handle(await fetch(`${GRAPH()}/${path}?${qs}`));
}

export async function gpost(path, token, params = {}, { video = false } = {}) {
  const base = video ? GRAPH_VIDEO() : GRAPH();
  return handle(await fetch(`${base}/${path}`, {
    method: 'POST',
    body: toForm({ ...params, access_token: token }),
  }));
}

export async function gdelete(path, token) {
  return handle(await fetch(`${GRAPH()}/${path}?access_token=${encodeURIComponent(token)}`, { method: 'DELETE' }));
}

// Resumable upload host used by Reels and video Stories. Meta fetches the file from file_url.
export async function ruploadFromUrl(uploadUrl, token, fileUrl) {
  return handle(await fetch(uploadUrl, {
    method: 'POST',
    headers: { Authorization: `OAuth ${token}`, file_url: fileUrl },
  }));
}

// OAuth helpers (app-level, no page token)
export async function exchangeCode(code, redirectUri) {
  const qs = toForm({
    client_id: config.fbAppId,
    client_secret: config.fbAppSecret,
    redirect_uri: redirectUri,
    code,
  });
  return handle(await fetch(`${GRAPH()}/oauth/access_token?${qs}`));
}

export async function longLivedUserToken(shortToken) {
  const qs = toForm({
    grant_type: 'fb_exchange_token',
    client_id: config.fbAppId,
    client_secret: config.fbAppSecret,
    fb_exchange_token: shortToken,
  });
  return handle(await fetch(`${GRAPH()}/oauth/access_token?${qs}`));
}

// App-level webhook subscriptions. They use the app access token ("app id|app secret"), built here on the
// server and never logged or shown. A Page must be subscribed on both sides (app and Page) for an event to arrive.
const appToken = () => `${config.fbAppId}|${config.fbAppSecret}`;
export async function appSubscriptions() {
  const r = await handle(await fetch(`${GRAPH()}/${config.fbAppId}/subscriptions?${toForm({ access_token: appToken() })}`));
  return (r.data || []).map((s) => ({ object: s.object, callbackUrl: s.callback_url, active: !!s.active, fields: (s.fields || []).map((f) => f.name) }));
}
export async function subscribeAppPage({ callbackUrl, verifyToken, fields }) {
  return handle(await fetch(`${GRAPH()}/${config.fbAppId}/subscriptions`, {
    method: 'POST',
    body: toForm({ object: 'page', callback_url: callbackUrl, verify_token: verifyToken, fields: fields.join(','), include_values: 'true', access_token: appToken() }),
  }));
}

// The signed-in person's Facebook id and name (Facebook login to /admin; public_profile only).
export async function fetchMe(userToken) {
  return gget('me', userToken, { fields: 'id,name' });
}

// All pages the user manages, following pagination.
export async function fetchUserPages(userToken) {
  const out = [];
  let url = `${GRAPH()}/me/accounts?${toForm({
    fields: 'id,name,category,access_token,tasks',
    limit: 100,
    access_token: userToken,
  })}`;
  while (url) {
    const data = await handle(await fetch(url));
    out.push(...(data.data || []));
    url = data.paging?.next || null;
  }
  return out;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
