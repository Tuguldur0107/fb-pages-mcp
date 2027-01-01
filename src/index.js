import express from 'express';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config, FB_SCOPES } from './config.js';
import { migrate, upsertPage, listPages } from './db.js';
import { buildMcpServer } from './mcp.js';
import { startScheduler } from './scheduler.js';
import { ensureMediaDir } from './media.js';
import { signState, verifyState, safeEqual } from './crypto.js';
import { exchangeCode, longLivedUserToken, fetchUserPages, fetchMe, appSubscriptions, subscribeAppPage } from './graph.js';
import { mountBot, botStore, botMessenger, botActions, botSettings, botNotify } from './bot/index.js';
import { createAdminRouter } from './admin.js';
import { approvals, draftStore, officeStore, officeScheduled, officeThumb, opsStore, opsAgents, talkStore, studyStore, studies, chats, chatStore, taskStore, startOpsAgents, boosts, watchBoosts } from './agency/index.js';
import { startAdsLogin, isAdsLogin, finishAdsLogin } from './adslogin.js';
import { mountLegal } from './legal.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const baseUrl = (req) => config.baseUrl || `${req.protocol}://${req.get('host')}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#1c1e21}
a.btn{display:inline-block;background:#1877f2;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none}
li{margin:4px 0}.muted{color:#65676b;font-size:14px}</style><h1>${esc(title)}</h1>${body}`;

app.get('/health', (_req, res) => res.json({ ok: true }));
mountLegal(app);
app.get('/', (_req, res) => res.type('text').send('fb-pages-mcp is running.'));

// ---------- MCP endpoint (secret in path; Claude custom connector URL) ----------
const mcpAuth = (req, res, next) => (safeEqual(req.params.secret, config.mcpSecret) ? next() : res.status(404).end());

app.post('/mcp/:secret', mcpAuth, express.json({ limit: '2mb' }), async (req, res) => {
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('[mcp]', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});
const notAllowed = (_req, res) => res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
app.get('/mcp/:secret', mcpAuth, notAllowed);
app.delete('/mcp/:secret', mcpAuth, notAllowed);

// ---------- Facebook login: connect the Pages you admin ----------
app.get('/auth/login', (req, res) => {
  if (!safeEqual(req.query.key || '', config.mcpSecret)) return res.status(404).end();
  if (!config.fbAppId || !config.fbAppSecret) {
    return res.status(500).send(page('Not configured', '<p>Set FB_APP_ID and FB_APP_SECRET in Railway variables first.</p>'));
  }
  const params = new URLSearchParams({
    client_id: config.fbAppId,
    redirect_uri: `${baseUrl(req)}/auth/callback`,
    state: signState(),
    response_type: 'code',
  });
  if (config.fbLoginConfigId) params.set('config_id', config.fbLoginConfigId);
  else params.set('scope', FB_SCOPES.join(','));
  res.redirect(`https://www.facebook.com/${config.graphVersion}/dialog/oauth?${params}`);
});

app.get('/auth/callback', async (req, res) => {
  if (isAdsLogin(req)) {
    return finishAdsLogin(req, res, { exchange: (code) => exchangeCode(code, `${baseUrl(req)}/auth/callback`), longLived: longLivedUserToken, me: fetchMe, connect: boosts.connect });
  }
  try {
    if (req.query.error) throw new Error(String(req.query.error_description || req.query.error));
    if (!verifyState(req.query.state)) throw new Error('Login link expired or invalid. Start again from /auth/login.');
    const short = await exchangeCode(String(req.query.code), `${baseUrl(req)}/auth/callback`);
    const long = await longLivedUserToken(short.access_token);
    // Page tokens derived from a long-lived user token do not expire.
    const fbPages = await fetchUserPages(long.access_token);
    const usable = fbPages.filter((p) => !p.tasks || p.tasks.includes('CREATE_CONTENT'));
    for (const p of usable) await upsertPage({ id: p.id, name: p.name, category: p.category, token: p.access_token });
    const skipped = fbPages.filter((p) => !usable.includes(p));
    res.send(page('Pages connected ✅', `
      <p>${usable.length} page(s) connected:</p>
      <ul>${usable.map((p) => `<li><b>${esc(p.name)}</b> <span class="muted">${esc(p.category || '')} · ${esc(p.id)}</span></li>`).join('')}</ul>
      ${skipped.length ? `<p class="muted">Skipped (no content permission): ${skipped.map((p) => esc(p.name)).join(', ')}</p>` : ''}
      <p>You can close this tab and go back to Claude. To add pages later, log in again.</p>`));
  } catch (e) {
    console.error('[auth]', e.message);
    res.status(400).send(page('Connection failed', `<p>${esc(e.message)}</p>`));
  }
});

// Status page behind the same key: which pages are connected.
app.get('/auth/status', async (req, res) => {
  if (!safeEqual(req.query.key || '', config.mcpSecret)) return res.status(404).end();
  const pages = await listPages();
  res.send(page('Connected pages', `<ul>${pages.map((p) => `<li>${esc(p.name)} <span class="muted">${esc(p.id)}</span></li>`).join('') || '<li>None yet</li>'}</ul>
    <p><a class="btn" href="/auth/login?key=${encodeURIComponent(req.query.key)}">Connect / refresh pages with Facebook</a></p>`));
});

// ---------- Public media (unguessable names) for Meta to fetch ----------
app.get('/media/:file', (req, res) => {
  const f = req.params.file;
  if (!/^[0-9a-f-]{36}\.(mp4|png)$/.test(f)) return res.status(404).end();
  res.sendFile(path.join(config.mediaDir, f), { maxAge: '1d' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
});

async function main() {
  await migrate();
  await ensureMediaDir();
  startScheduler();
  mountBot(app);
  startOpsAgents();
  watchBoosts();
  app.use(createAdminRouter({
    secret: config.mcpSecret,
    sessionKey: Buffer.from(config.tokenEncKey, 'hex'),
    store: botStore, messenger: botMessenger, actions: botActions, settings: botSettings, notify: botNotify, listPages,
    agency: { approvals, drafts: draftStore, office: officeStore, ops: opsStore, runOps: opsAgents.run, scheduled: officeScheduled, talk: talkStore, studyStore, study: studies.run, thumb: officeThumb, chat: chats.send, chatStore, tasks: taskStore, boosts },
    adsLogin: config.fbAppId && config.fbAppSecret ? (base) => startAdsLogin({ appId: config.fbAppId, version: config.graphVersion, redirectUri: `${base}/auth/callback` }) : null,
    appId: config.fbAppId,
    publicBase: config.baseUrl,
    // The app's own Page-object webhook fields. "Хадгалах" with comments on adds "feed" here too.
    appHooks: config.fbAppId && config.fbAppSecret && config.bot.verifyToken ? {
      list: () => appSubscriptions(),
      async addFeed(defaultCallback) {
        const cur = (await appSubscriptions()).find((s) => s.object === 'page');
        const fields = [...new Set([...(cur?.fields || []), 'feed'])];
        const callbackUrl = cur?.callbackUrl || defaultCallback;
        await subscribeAppPage({ callbackUrl, verifyToken: config.bot.verifyToken, fields });
        return { callbackUrl, fields };
      },
    } : null,
    fbLogin: config.fbAppId && config.fbAppSecret ? {
      appId: config.fbAppId, graphVersion: config.graphVersion, configId: process.env.FB_LOGIN_CONFIG_ID || '',
      exchange: (code, redirectUri) => exchangeCode(code, redirectUri),
      me: (token) => fetchMe(token),
    } : null,
    tzOffsetMinutes: config.bot.tzOffsetMinutes, dailyCostUsd: config.bot.dailyCostUsd,
  }));
  app.listen(config.port, () => console.log(`fb-pages-mcp listening on :${config.port}`));
}

main().catch((e) => { console.error(e); process.exit(1); });
