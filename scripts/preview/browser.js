// Runs the dashboard's real server code inside a browser page, with the made-up data, so its pages can be
// clicked through in a real browser where no local server can be opened.
//   const d = await (await import(blobOf(browser.js))).start(baseUrl)   // baseUrl: raw files of one commit
//   d.open('/admin/approvals', 390)                                     // shows it in a 390 px wide frame
// Only the frame's own /admin links, forms and fetches are answered; everything else is left alone.
const SHIM = {
  'node:path': 'const p={resolve:(...a)=>a.join("/"),join:(...a)=>a.join("/"),basename:(s)=>String(s).split("/").pop(),dirname:(s)=>String(s).split("/").slice(0,-1).join("/")||"/",extname:(s)=>{const m=/\\.[^.]+$/.exec(s);return m?m[0]:""}};export default p;',
  'node:fs/promises': 'export const readFile=async()=>{throw new Error("no files here")};export default {readFile};',
  'node:crypto': 'const h={update(){return h},digest:(e)=>e?"sig":Buffer.from("sig")};const c={createHmac:()=>h,createHash:()=>h,timingSafeEqual:(a,b)=>String(a)===String(b),randomBytes:()=>Buffer.from("00"),randomUUID:()=>"0",scryptSync:()=>Buffer.from("s")};export default c;',
  express: 'const E=()=>{throw new Error("no server")};E.Router=()=>{const L=[];const add=(m)=>(p,...f)=>{if(typeof p==="function"){f.unshift(p);p="*"}f.flat().forEach((fn)=>L.push([m,p,fn]));};return{L,get:add("GET"),post:add("POST"),use:add("USE")}};E.urlencoded=E.raw=E.json=()=>(q,s,n)=>n();export default E;',
};
const Buf = { from: (v, enc) => { const s = typeof v === 'string' ? (enc === 'base64url' || enc === 'base64' ? atob(v.replace(/-/g, '+').replace(/_/g, '/')) : v) : String(v); return { length: s.length, toString: (e) => (e === 'base64url' ? btoa(s) : s) }; }, alloc: () => 'k' };

export async function start(base) {
  globalThis.Buffer ??= Buf; globalThis.process ??= { env: {} };
  const urls = new Map();
  const blob = (js) => URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  for (const [k, v] of Object.entries(SHIM)) urls.set(k, blob(v));
  const load = async (path) => {
    if (urls.has(path)) return urls.get(path);
    let js = await (await fetch(`${base}/${path}`)).text();
    for (const [, spec] of [...js.matchAll(/^(?:import|export)[^;]*?from '([^']+)';/gm)]) {
      const target = spec.startsWith('.') ? new URL(spec, `http://x/${path}`).pathname.slice(1) : spec;
      js = js.replaceAll(`from '${spec}'`, `from '${await load(target)}'`);
    }
    js = js.replaceAll('import.meta.url', "'http://x/src/a/b.js'").replaceAll('`/admin/office/thumb/${Number(id)}`', "(globalThis.sampleThumbs[Number(id)] || '')");
    urls.set(path, blob(js));
    return urls.get(path);
  };
  const mod = async (p) => import(await load(p));
  const { createAdminRouter } = await mod('src/admin.js');
  const { createBotActions } = await mod('src/bot/actions.js');
  const { createSettings } = await mod('src/bot/settings.js');
  const { sampleDeps } = await mod('scripts/preview/sample.js');
  const s = sampleDeps({ wait: 1500 });
  globalThis.sampleThumbs = Object.fromEntries(s.rows.map((d) => [d.id, d.image_urls[0]])); // the frame has no server to ask
  const r = createAdminRouter({ ...s.deps, actions: createBotActions({ store: s.deps.store, messenger: s.deps.messenger, pauseHours: 24 }), settings: createSettings({ store: s.deps.store, env: {} }) });
  const match = (layer, method, path) => {
    const [m, p] = layer;
    if (m !== 'USE' && m !== method) return null;
    if (p === '*') return {};
    const re = new RegExp(`^${p.replace(/:(\w+)/g, '(?<$1>[^/]+)')}${m === 'USE' ? '(?:/|$)' : '/?$'}`);
    const x = re.exec(path);
    return x ? { ...x.groups } : null;
  };
  const jar = { admin_session: `${Date.now() + 29.9 * 864e5}.${Date.now()}.0.sig` };
  async function request(method, url, body = {}, headers = {}) {
    const u = new URL(url, 'http://sample.local');
    const h = { host: 'sample.local', origin: 'http://sample.local', referer: `http://sample.local${d.at || '/admin'}`, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    const req = { method, path: u.pathname, originalUrl: u.pathname + u.search, url: u.pathname, query: Object.fromEntries(u.searchParams), body, headers: h, ip: '1', protocol: 'http', get: (k) => h[k.toLowerCase()], accepts: () => true };
    return new Promise((resolve, reject) => {
      const head = {};
      const res = { locals: {}, statusCode: 200, setHeader(k, v) { head[k.toLowerCase()] = v; if (k.toLowerCase() === 'set-cookie') [].concat(v).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }); return res; }, append(k, v) { return res.setHeader(k, v); }, set(k, v) { return res.setHeader(k, v); }, status(c) { res.statusCode = c; return res; }, type(x) { head['content-type'] = x; return res; },
        send(b) { resolve({ status: res.statusCode, head, body: b }); return res; }, json(b) { head['content-type'] = 'application/json'; return res.send(JSON.stringify(b)); }, end() { return res.send(''); }, redirect(c, to) { resolve({ status: c, head, to: to ?? c }); return res; } };
      let i = 0;
      const next = (e) => {
        if (e) return reject(e);
        const layer = r.L[i++];
        if (!layer) return res.status(404).send('Not found');
        const params = match(layer, method, u.pathname);
        if (!params) return next();
        req.params = params;
        return Promise.resolve(layer[2](req, res, next)).catch(reject);
      };
      next();
    });
  }
  const d = {
    ...s, request, at: '', log: [], frame: null,
    /** Shows a page in a frame of this width and answers its links and forms. */
    async open(url, width = d.width || 390, height = d.height || 800) {
      let x = await request('GET', url);
      for (let k = 0; x.to && k < 5; k++) { url = x.to; x = await request('GET', url); }
      Object.assign(d, { at: url, width, height });
      const f = document.createElement('iframe');
      f.style.cssText = `width:${width}px;height:${height}px;border:1px solid #999;display:block;margin:0 auto;background:#fff`;
      d.frame?.remove(); d.frame = f; document.body.append(f);
      const w = f.contentWindow;
      w.fetch = async (p, o = {}) => { const m = (o.method || 'GET').toUpperCase(); const b = o.body ? Object.fromEntries(new URLSearchParams(String(o.body))) : {}; let y = await request(m, String(p), b, Object.fromEntries(Object.entries(o.headers || {}).map(([k, v]) => [k.toLowerCase(), v]))); d.log.push([m, String(p), b, y.status, y.to || '']); if (y.to) y = await request('GET', y.to); return new Response(y.body, { status: y.status, headers: { 'content-type': y.head['content-type'] || 'text/html' } }); };
      w.sampleThumbs = globalThis.sampleThumbs;
      w.document.open(); w.document.write(await inline(String(x.body))); w.document.close();
      w.document.addEventListener('click', (e) => { const a = e.target.closest?.('a[href^="/admin"]'); if (a && !e.defaultPrevented) { e.preventDefault(); d.open(a.getAttribute('href')); } });
      w.addEventListener('submit', (e) => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        const form = e.target; const body = {};
        for (const [k, v] of new w.FormData(form, e.submitter)) body[k] = k in body ? [].concat(body[k], v) : v;
        const to = form.getAttribute('action'); const m = (form.method || 'get').toUpperCase();
        if (m === 'GET') return d.open(`${to}?${new URLSearchParams(body)}`);
        return request(m, to, body).then((y) => { d.log.push([m, to, body, y.status, y.to && decodeURIComponent(y.to)]); return y.to ? d.open(y.to) : w.document.body.replaceChildren(String(y.body)); });
      });
      await new Promise((ok) => setTimeout(ok, 250));
      return d.fit();
    },
    /** Sideways overflow of the page in the frame, and the elements that cause it. */
    fit() {
      const doc = d.frame.contentDocument; const el = doc.documentElement; const W = d.frame.contentWindow.innerWidth;
      const scrolls = (n) => { for (let p = n.parentElement; p && p !== doc.body; p = p.parentElement) if (/auto|scroll|hidden/.test(d.frame.contentWindow.getComputedStyle(p).overflowX)) return true; return false; };
      const out = [...doc.querySelectorAll('body *')].filter((n) => { const b = n.getBoundingClientRect(); return b.width && b.right > W + 1 && !scrolls(n); });
      const inner = [...doc.querySelectorAll('.tbl')].filter((n) => n.scrollWidth > n.clientWidth + 2).map((n) => `${n.scrollWidth}/${n.clientWidth}`);
      const small = [...doc.querySelectorAll('button,a.btn,select,input:not([type=hidden]),.chip,.tabs-m a')].filter((n) => { const b = n.getBoundingClientRect(); return b.width && b.height < 36; }).map((n) => `${(n.textContent || n.name || n.type).trim().slice(0, 18)}:${Math.round(n.getBoundingClientRect().height)}`);
      return { at: d.at, W, page: el.scrollWidth, out: out.slice(0, 5).map((n) => `${n.tagName}.${String(n.className.baseVal ?? n.className).slice(0, 24)}:${Math.round(n.getBoundingClientRect().right)}`), tables: inner, small: [...new Set(small)].slice(0, 12) };
    },
  };
  // Page files that are served by the dashboard itself are put into the page, since the frame has no server.
  async function inline(html) {
    for (const [tag, src] of [...html.matchAll(/<script type="module" src="(\/admin\/[^"]+)"><\/script>/g)]) html = html.replace(tag, () => `<script type="module" src="${scripts[src] || ''}"></script>`);
    for (const [tag, href] of [...html.matchAll(/<link rel="stylesheet" href="(\/admin\/[^"]+)">/g)]) { const css = await (await fetch(`${base}/src/admin/office/${href.split('/').pop()}`)).text(); html = html.replace(tag, () => `<style>${css}</style>`); }
    return html;
  }
  const scripts = { '/admin/assets/office.js': await load('src/admin/office/office.js') };
  return d;
}
