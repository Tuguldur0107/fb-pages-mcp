// Poster composer for the content studio: brand template + optional photo + Mongolian text -> PNG.
// Text is measured and wrapped, and shrinks until it fits, so agents can pass plain copy.
import path from 'node:path';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { brandKit, BRAND_ASSETS, FONT_DIR } from './brandkit.js';

export const SIZES = {
  '4:5': [1080, 1350], // feed (default)
  '1:1': [1080, 1080],
  '9:16': [1080, 1920], // story / reel cover
};
export const TEMPLATES = ['hero', 'offer', 'tips'];
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

let fontsReady = false;
export function registerFonts() {
  if (fontsReady) return;
  const files = { InterR: 'Inter-Regular.otf', InterM: 'Inter-Medium.otf', InterS: 'Inter-SemiBold.otf', InterB: 'Inter-Bold.otf', InterX: 'InterDisplay-ExtraBold.otf' };
  for (const [alias, file] of Object.entries(files)) GlobalFonts.registerFromPath(path.join(FONT_DIR, file), alias);
  fontsReady = true;
}

const logoCache = new Map();
async function logo(file) {
  if (!file) return null;
  if (!logoCache.has(file)) logoCache.set(file, await loadImage(path.join(BRAND_ASSETS, file)));
  return logoCache.get(file);
}

/** Downloads a background photo (https only, size-capped). */
export async function fetchImage(url, fetchImpl = fetch) {
  if (!/^https:\/\//.test(String(url))) throw new Error('Background image must be an https URL.');
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Could not download the background image (${res.status}).`);
  if (Number(res.headers.get('content-length') || 0) > MAX_IMAGE_BYTES) throw new Error('Background image is larger than 15 MB.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('Background image is larger than 15 MB.');
  return buf;
}

// ---------- text helpers ----------
const font = (face, size) => `${size}px ${face}`;

function wrap(ctx, text, width) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const t = line ? `${line} ${word}` : word;
      if (ctx.measureText(t).width <= width || !line) line = t;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

// Largest size from max down to min whose wrapped text fits in maxLines and every line fits the width.
function fit(ctx, text, face, { max, min, width, maxLines }) {
  for (let s = max; s >= min; s -= 2) {
    ctx.font = font(face, s);
    const lines = wrap(ctx, text, width);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= width)) return { size: s, lines };
  }
  ctx.font = font(face, min);
  const lines = wrap(ctx, text, width);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].replace(/\s*\S*$/, '')}…`;
    return { size: min, lines: kept, cut: true };
  }
  return { size: min, lines };
}

function drawLines(ctx, { lines, size }, x, y, { face, color, lh = 1.15, align = 'left' }) {
  ctx.font = font(face, size);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * size * lh));
  return y + lines.length * size * lh;
}
const blockH = ({ lines, size }, lh = 1.15) => lines.length * size * lh;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function pill(ctx, text, x, y, { bg, fg, size = 30, face = 'InterB', padX = 30, padY = 16, alignRight = false }) {
  ctx.font = font(face, size);
  const w = ctx.measureText(text).width + padX * 2;
  const h = size + padY * 2;
  const left = alignRight ? x - w : x;
  ctx.fillStyle = bg;
  roundRect(ctx, left, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + padX, y + h / 2 + 1);
  return { w, h };
}

function cover(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const sw = w / s; const sh = h / s;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

async function brandMark(ctx, kit, x, y, { dark, h = 72 }) {
  const img = await logo(dark ? kit.logoOnDark : kit.logo);
  let cx = x;
  if (img) { ctx.drawImage(img, x, y, (img.width / img.height) * h, h); cx += (img.width / img.height) * h + 18; }
  ctx.font = font('InterB', Math.round(h * 0.5));
  ctx.fillStyle = dark ? kit.colors.onPrimary : kit.colors.primary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(kit.wordmark, cx, y + h / 2);
}

function decor(ctx, kit, W, H) {
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.strokeStyle = kit.colors.accent;
  ctx.lineWidth = 18;
  for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(W * 0.92, H * 0.18, 140 + i * 70, 0, Math.PI * 2); ctx.stroke(); }
  ctx.restore();
}

// ---------- templates ----------
async function hero(ctx, kit, W, H, o, pad) {
  const c = kit.colors;
  const M = 64;
  if (o.image) {
    cover(ctx, o.image, 0, 0, W, H);
    const g = ctx.createLinearGradient(0, H * 0.3, 0, H);
    g.addColorStop(0, hexA(c.primary, 0));
    g.addColorStop(0.45, hexA(c.primary, 0.78));
    g.addColorStop(1, hexA(c.primary, 0.96));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const t = ctx.createLinearGradient(0, 0, 0, 260 + pad.top);
    t.addColorStop(0, hexA(c.primary, 0.55)); t.addColorStop(1, hexA(c.primary, 0));
    ctx.fillStyle = t; ctx.fillRect(0, 0, W, 260 + pad.top);
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, c.primary); g.addColorStop(1, c.primary2);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    decor(ctx, kit, W, H);
  }
  await brandMark(ctx, kit, M, M + pad.top, { dark: true });
  if (o.badge) pill(ctx, o.badge, W - M, M + pad.top + 4, { bg: c.accent, fg: c.onAccent || '#fff', size: 28, alignRight: true });

  const width = W - 2 * M;
  const head = fit(ctx, o.headline, 'InterX', { max: 96, min: 52, width, maxLines: 3 });
  const sub = o.subhead ? fit(ctx, o.subhead, 'InterM', { max: 38, min: 28, width, maxLines: 3 }) : null;
  const footerY = H - M - pad.bottom - 30;
  let y = footerY - 40;
  const ctaH = o.cta ? 30 + 32 : 0;
  y -= ctaH + (o.cta ? 34 : 0);
  if (sub) y -= blockH(sub, 1.3) + 22;
  y -= blockH(head, 1.08);
  y = drawLines(ctx, head, M, y, { face: 'InterX', color: c.onPrimary, lh: 1.08 });
  if (sub) { y += 22; y = drawLines(ctx, sub, M, y, { face: 'InterM', color: hexA('#FFFFFF', 0.88), lh: 1.3 }); }
  if (o.cta) { y += 34; pill(ctx, o.cta, M, y, { bg: c.accent, fg: c.onAccent || '#fff', size: 30 }); }
  ctx.fillStyle = hexA('#FFFFFF', 0.25); ctx.fillRect(M, footerY - 8, width, 2);
  ctx.font = font('InterM', 26); ctx.fillStyle = hexA('#FFFFFF', 0.85); ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(o.footer, M, footerY + 6);
}

function check(ctx, x, y, r, c) {
  ctx.fillStyle = c.accent; ctx.beginPath(); ctx.arc(x + r, y + r, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = c.onAccent || '#fff'; ctx.lineWidth = r * 0.28; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(x + r * 0.55, y + r * 1.02); ctx.lineTo(x + r * 0.88, y + r * 1.35); ctx.lineTo(x + r * 1.48, y + r * 0.7); ctx.stroke();
}

// Draws the whole image inside the box on a soft panel (for product photos on white).
// The panel takes the photo's own corner colour, so a product shot on a grey or white backdrop blends in.
function cornerColor(img) {
  const k = createCanvas(1, 1).getContext('2d');
  k.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
  const [r, g, b, a] = k.getImageData(0, 0, 1, 1).data;
  return a < 200 ? '#FFFFFF' : `rgb(${r},${g},${b})`;
}

function contain(ctx, img, x, y, w, h) {
  ctx.fillStyle = cornerColor(img); roundRect(ctx, x, y, w, h, 28); ctx.fill();
  const s = Math.min((w - 48) / img.width, (h - 48) / img.height);
  const dw = img.width * s; const dh = img.height * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

async function offer(ctx, kit, W, H, o, pad) {
  const c = kit.colors;
  const M = 64;
  ctx.fillStyle = c.paper; ctx.fillRect(0, 0, W, H);
  const width = W - 2 * M;
  const top = M + pad.top;
  await brandMark(ctx, kit, M, top, { dark: false, h: 64 });
  if (o.badge) pill(ctx, o.badge, W - M, top + 2, { bg: c.accent, fg: c.onAccent || '#fff', size: 26, alignRight: true });
  const footerH = 96;
  const regionTop = top + 64 + 40;
  const regionBottom = H - footerH - pad.bottom - 44;
  const region = regionBottom - regionTop;
  const tall = H / W > 1.5;
  // Text first: it decides how much room the picture gets.
  const head = fit(ctx, o.headline, 'InterX', { max: o.image ? 80 : 92, min: 46, width, maxLines: 3 });
  const sub = o.subhead ? fit(ctx, o.subhead, 'InterM', { max: o.image ? 34 : 38, min: 26, width, maxLines: 3 }) : null;
  const items = o.bullets || [];
  const ctaH = o.cta ? 62 + 34 : 0;
  const textTop = blockH(head, 1.08) + (sub ? 18 + blockH(sub, 1.3) : 0) + (items.length ? 34 : 0);
  const rowH = (lines, size) => lines.length * size * 1.3 + 22;
  const maxBullet = o.image ? 34 : (tall ? 42 : 38);
  const minImage = o.image ? Math.round(region * 0.3) : 0;
  let size = maxBullet;
  let blocks = [];
  for (; size >= 24; size -= 2) {
    blocks = items.map((b) => { ctx.font = font('InterM', size); return wrap(ctx, b, width - 64); });
    if (textTop + blocks.reduce((a, l) => a + rowH(l, size), 0) + ctaH + minImage + (o.image ? 40 : 0) <= region) break;
  }
  const listH = blocks.reduce((a, l) => a + rowH(l, size), 0);
  const textH = textTop + listH + ctaH;
  let y = regionTop;
  if (o.image) {
    const ih = Math.max(minImage, Math.min(Math.round(region * 0.55), region - textH - 40));
    if (o.imageFit === 'cover') { ctx.save(); roundRect(ctx, M, y, width, ih, 28); ctx.clip(); cover(ctx, o.image, M, y, width, ih); ctx.restore(); }
    else contain(ctx, o.image, M, y, width, ih);
    y += ih + 40;
    y += Math.max(0, (regionBottom - y - textH) / 2);
  } else {
    y += Math.max(0, (region - textH) / 2); // no picture: center the text block
  }
  y = drawLines(ctx, head, M, y, { face: 'InterX', color: c.primary, lh: 1.08 });
  if (sub) y = drawLines(ctx, sub, M, y + 18, { face: 'InterM', color: c.muted, lh: 1.3 });
  if (items.length) y += 34;
  blocks.forEach((lines) => {
    check(ctx, M, y + 2, size * 0.55, c);
    y = drawLines(ctx, { lines, size }, M + 64, y, { face: 'InterM', color: c.ink, lh: 1.3 }) + 22;
  });
  if (o.cta) pill(ctx, o.cta, M, y + 34 - 22, { bg: c.primary, fg: c.onPrimary || '#fff', size: 30 });
  ctx.fillStyle = c.primary; ctx.fillRect(0, H - footerH - pad.bottom, W, footerH + pad.bottom);
  ctx.font = font('InterS', 28); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(o.footer, W / 2, H - pad.bottom - footerH / 2);
}

async function tips(ctx, kit, W, H, o, pad) {
  const c = kit.colors;
  const M = 64;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, c.primary); g.addColorStop(1, c.primary2);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  decor(ctx, kit, W, H);
  const width = W - 2 * M;
  const top = M + pad.top;
  await brandMark(ctx, kit, M, top, { dark: true, h: 64 });
  if (o.badge) pill(ctx, o.badge, W - M, top + 2, { bg: c.accent, fg: c.onAccent || '#fff', size: 26, alignRight: true });
  const footerY = H - M - pad.bottom - 30;
  const regionTop = top + 64 + 48;
  const regionBottom = footerY - 30;
  const tall = H / W > 1.5;
  const head = fit(ctx, o.headline, 'InterX', { max: tall ? 96 : 84, min: 48, width, maxLines: 3 });
  const sub = o.subhead ? fit(ctx, o.subhead, 'InterM', { max: tall ? 38 : 34, min: 26, width, maxLines: 2 }) : null;
  const headH = blockH(head, 1.08) + (sub ? 18 + blockH(sub, 1.3) : 0) + 44;
  const ctaH = o.cta ? 110 : 0;
  const items = o.bullets || [];
  const rowH = (lines, size) => Math.max(lines.length * size * 1.3, 64) + 26;
  let size = tall ? 44 : 36;
  let blocks;
  for (; size >= 24; size -= 2) {
    blocks = items.map((b) => { ctx.font = font('InterS', size); return wrap(ctx, b, width - 96); });
    if (blocks.reduce((a, l) => a + rowH(l, size), 0) <= regionBottom - regionTop - headH - ctaH) break;
  }
  const listH = blocks.reduce((a, l) => a + rowH(l, size), 0);
  // Center the whole block between the brand row and the footer.
  let y = regionTop + Math.max(0, (regionBottom - regionTop - headH - listH - ctaH) / 2);
  y = drawLines(ctx, head, M, y, { face: 'InterX', color: '#fff', lh: 1.08 });
  if (sub) y = drawLines(ctx, sub, M, y + 18, { face: 'InterM', color: hexA('#FFFFFF', 0.8), lh: 1.3 });
  y += 44;
  const r = Math.max(30, Math.round(size * 0.8));
  blocks.forEach((lines, i) => {
    const rowTop = y;
    const textH = lines.length * size * 1.3;
    const boxH = Math.max(textH, r * 2);
    ctx.fillStyle = c.accent; ctx.beginPath(); ctx.arc(M + r, rowTop + boxH / 2, r, 0, Math.PI * 2); ctx.fill();
    ctx.font = font('InterX', Math.round(r * 1.05)); ctx.fillStyle = c.onAccent || '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), M + r, rowTop + boxH / 2 + 1);
    drawLines(ctx, { lines, size }, M + r * 2 + 32, rowTop + (boxH - textH) / 2, { face: 'InterS', color: '#fff', lh: 1.3 });
    y = rowTop + boxH + 26;
  });
  if (o.cta) pill(ctx, o.cta, M, y + 20, { bg: c.accent, fg: c.onAccent || '#fff', size: tall ? 34 : 30 });
  ctx.fillStyle = hexA('#FFFFFF', 0.25); ctx.fillRect(M, footerY - 8, width, 2);
  ctx.font = font('InterM', 26); ctx.fillStyle = hexA('#FFFFFF', 0.85); ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(o.footer, M, footerY + 6);
}

const RENDER = { hero, offer, tips };

/** Checks poster input; returns a list of problems (empty when fine). */
export function posterProblems(o) {
  const p = [];
  if (!o.headline || !String(o.headline).trim()) p.push('headline is required');
  if (String(o.headline || '').length > 120) p.push('headline is longer than 120 characters');
  if (o.subhead && String(o.subhead).length > 220) p.push('subhead is longer than 220 characters');
  if (o.template && !TEMPLATES.includes(o.template)) p.push(`template must be one of ${TEMPLATES.join(', ')}`);
  if (o.size && !SIZES[o.size]) p.push(`size must be one of ${Object.keys(SIZES).join(', ')}`);
  if ((o.bullets || []).length > 6) p.push('at most 6 bullets');
  if ((o.bullets || []).some((b) => String(b).length > 140)) p.push('each bullet must be 140 characters or fewer');
  if (o.template === 'tips' && (o.bullets || []).length < 2) p.push('the tips template needs at least 2 bullets');
  if (o.cta && String(o.cta).length > 40) p.push('cta must be 40 characters or fewer');
  if (o.badge && String(o.badge).length > 28) p.push('badge must be 28 characters or fewer');
  if (o.imageFit && !['cover', 'contain'].includes(o.imageFit)) p.push('image_fit must be cover or contain');
  return p;
}

/**
 * Renders a poster and returns PNG bytes.
 * opts: { brand, template='hero', size='4:5', headline, subhead?, bullets?, cta?, badge?, footer?, image?: Buffer,
 *         imageFit?: 'contain' | 'cover' (offer template; contain keeps a product photo whole) }
 */
export async function renderPoster(opts) {
  const problems = posterProblems(opts);
  if (problems.length) throw new Error(`Poster input: ${problems.join('; ')}`);
  registerFonts();
  const kit = brandKit(opts.brand);
  const [W, H] = SIZES[opts.size || '4:5'];
  // 9:16 covers lose their top and bottom to the Story/Reel interface.
  const pad = opts.size === '9:16' ? { top: 180, bottom: 260 } : { top: 0, bottom: 0 };
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const image = opts.image ? await loadImage(opts.image) : null;
  await RENDER[opts.template || 'hero'](ctx, kit, W, H, {
    ...opts, image, footer: opts.footer || kit.contact, bullets: (opts.bullets || []).map(String),
  }, pad);
  return canvas.encode('png');
}
