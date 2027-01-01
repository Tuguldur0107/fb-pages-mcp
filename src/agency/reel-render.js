// Draws a reel frame by frame and encodes it. Runs as its own process (src/agency/reel.js starts it), so the
// bot and the dashboard stay quick while it works: node reel-render.js out.mp4 < script.json
// Everything in it is ours: brand fonts and logos, our product photos, text, and a sound made from sine waves.
// No person, no generated picture, no credits.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { brandKit, BRAND_ASSETS, PRODUCT_DIR } from './brandkit.js';
import { registerFonts } from './poster.js';
import { sceneLength } from './reel-script.js';

const W = 1080; const H = 1920; const FPS = 30; const M = 72;
const clamp = (x) => Math.max(0, Math.min(1, x));
const out3 = (x) => 1 - (1 - clamp(x)) ** 3;
const back = (x) => { const t = clamp(x) - 1; return 1 + 2.4 * t ** 3 + 1.4 * t ** 2; };
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; };

// ---------- Text that appears word by word
/** Lines of words with their places; the largest size that fits. marked: words drawn in the accent colour. */
function layout(ctx, text, { face, max, min, width, lines: most, marked = '' }) {
  const words = String(text).trim().split(/\s+/);
  const key = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const hot = new Set(String(marked).split(/\s+/).map(key).filter(Boolean));
  for (let size = max; ; size -= 4) {
    ctx.font = `${size}px ${face}`;
    const gap = ctx.measureText(' ').width;
    const lines = [[]]; let x = 0; let fits = true;
    for (const w of words) {
      const ww = ctx.measureText(w).width;
      if (ww > width) fits = false;
      if (x && x + ww > width) { lines.push([]); x = 0; }
      lines.at(-1).push({ w, x, hot: hot.has(key(w)) }); x += ww + gap;
    }
    if ((fits && lines.length <= most) || size <= min) return { size, face, lines, height: lines.length * size * 1.14 };
  }
}
function words(ctx, L, x, y, t, { color, accent, step = 0.07 }) {
  ctx.font = `${L.size}px ${L.face}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  let i = 0;
  L.lines.forEach((line, row) => line.forEach((p) => {
    const k = out3((t - i * step) / 0.3); i += 1;
    if (k <= 0) return;
    ctx.globalAlpha = k; ctx.fillStyle = p.hot ? accent : color;
    ctx.fillText(p.w, x + p.x, y + row * L.size * 1.14 + (1 - k) * 46);
  }));
  ctx.globalAlpha = 1;
}
const box = (ctx, x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); };

// ---------- Scenes. Each draws itself at t seconds of its own time; d is its length.
const WHITE = '#FFFFFF';
function waves(ctx, c, cx, cy, t, from = 120) {
  ctx.lineWidth = 7; ctx.strokeStyle = c.accent;
  for (let i = 0; i < 4; i += 1) {
    const p = ((t * 0.45 + i / 4) % 1);
    ctx.globalAlpha = 0.34 * (1 - p); ctx.beginPath(); ctx.arc(cx, cy, from + p * 640, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
const DRAW = {
  hook(ctx, { c }, s, t) {
    waves(ctx, c, W * 0.82, 560, t);
    const L = s.l ??= layout(ctx, s.text, { face: 'InterX', max: 148, min: 72, width: W - 2 * M - 40, lines: 6, marked: s.accent });
    words(ctx, L, M, 900 - L.height / 2, t, { color: WHITE, accent: c.accent, step: 0.09 });
    const k = out3((t - 0.2) / 0.5); ctx.fillStyle = c.accent; ctx.fillRect(M, 900 + L.height / 2 + 34, 220 * k, 12);
  },
  product(ctx, { c }, s, t, d, img) {
    const k = back(t / 0.45); const w = 860; const h = 700; const cx = W / 2; const cy = 720 + Math.sin(t * 2.2) * 9;
    waves(ctx, c, cx, cy, t, 380);
    ctx.save(); ctx.translate(cx, cy); ctx.scale(Math.max(0.01, k), Math.max(0.01, k)); ctx.rotate((1 - out3(t / 0.5)) * -0.09);
    ctx.fillStyle = s.paper; box(ctx, -w / 2, -h / 2, w, h, 56); ctx.fill(); ctx.save(); ctx.clip();
    const z = Math.min((w - 110) / img.width, (h - 110) / img.height) * (1 + 0.035 * clamp(t / d));
    ctx.drawImage(img, -img.width * z / 2, -img.height * z / 2, img.width * z, img.height * z);
    // A reader's line passing over the product once.
    const p = clamp((t - 0.55) / 0.9);
    if (p > 0 && p < 1) { const y = -h / 2 + p * h; const g = ctx.createLinearGradient(0, y - 150, 0, y); g.addColorStop(0, rgba(c.accent, 0)); g.addColorStop(1, rgba(c.accent, 0.42)); ctx.fillStyle = g; ctx.fillRect(-w / 2, y - 150, w, 150); ctx.fillStyle = c.accent; ctx.fillRect(-w / 2, y, w, 7); }
    ctx.restore(); ctx.restore();
    DRAW.title(ctx, { c }, s, t - 0.2, 1135);
  },
  list(ctx, { c }, s, t) {
    const L = s.l ??= layout(ctx, s.text, { face: 'InterX', max: 92, min: 54, width: W - 2 * M, lines: 3, marked: s.accent });
    words(ctx, L, M, 430, t, { color: WHITE, accent: c.accent });
    let y = 430 + L.height + 64;
    s.items.forEach((text, i) => {
      const at = t - 0.45 - i * 0.5; const k = out3(at / 0.35);
      const R = (s.rows ??= [])[i] ??= layout(ctx, text, { face: 'InterS', max: 54, min: 36, width: W - 2 * M - 190, lines: 2 });
      const h = Math.max(150, R.height + 62);
      if (k > 0) {
        ctx.globalAlpha = k; ctx.fillStyle = 'rgba(255,255,255,0.1)'; box(ctx, M + (1 - k) * 160, y, W - 2 * M, h, 34); ctx.fill();
        const q = back((at - 0.22) / 0.28); const x = M + 74 + (1 - k) * 160; const cy = y + h / 2;
        ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(x, cy, 34, 0, Math.PI * 2); ctx.stroke();
        if (q > 0) { ctx.fillStyle = c.accent; ctx.beginPath(); ctx.arc(x, cy, 38 * q, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = c.onAccent || WHITE; ctx.lineWidth = 9; ctx.lineCap = ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(x - 15, cy + 1); ctx.lineTo(x - 4, cy + 13); ctx.lineTo(x + 17, cy - 11); ctx.stroke(); }
        words(ctx, R, M + 142 + (1 - k) * 160, y + (h - R.height) / 2 + 4, 9, { color: WHITE, accent: c.accent });
        ctx.globalAlpha = 1;
      }
      y += h + 26;
    });
  },
  number(ctx, { c }, s, t) {
    waves(ctx, c, W / 2, 720, t, 260);
    const k = out3(t / 0.9); const end = s.number.value;
    const shown = `${Math.round(end * k).toLocaleString('en-US')}${s.number.unit}`; const full = `${end.toLocaleString('en-US')}${s.number.unit}`;
    let size = 330; do { size -= 10; ctx.font = `${size}px InterX`; } while (ctx.measureText(full).width > W - 2 * M && size > 90);
    ctx.fillStyle = c.accent; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.globalAlpha = clamp(t / 0.15); ctx.fillText(shown, W / 2, 720); ctx.globalAlpha = 1;
    DRAW.title(ctx, { c }, s, t - 0.35, 960);
  },
  text(ctx, k, s, t) { waves(ctx, k.c, W * 0.18, 620, t); DRAW.title(ctx, k, s, t, 0); },
  // Title and the smaller line under it. top 0: in the middle of the screen.
  title(ctx, { c }, s, t, top) {
    const L = s.l ??= layout(ctx, s.text, { face: 'InterX', max: top ? 84 : 112, min: 50, width: W - 2 * M, lines: top ? 3 : 5, marked: s.accent });
    const U = s.sub ? (s.u ??= layout(ctx, s.sub, { face: 'InterM', max: 46, min: 34, width: W - 2 * M, lines: 3 })) : null;
    const y = top || 880 - (L.height + (U ? U.height + 34 : 0)) / 2;
    words(ctx, L, M, y, t, { color: WHITE, accent: c.accent });
    if (U) words(ctx, U, M, y + L.height + 30, t - 0.35, { color: 'rgba(255,255,255,0.82)', accent: c.accent, step: 0.03 });
  },
  end(ctx, kit, s, t, d, img) {
    const { c } = kit;
    waves(ctx, c, W / 2, 560, t, 130);
    const k = Math.max(0.01, back(t / 0.4)); const h = 190 * k; const w = h * img.width / img.height;
    ctx.drawImage(img, W / 2 - w / 2, 560 - h / 2, w, h);
    ctx.font = '76px InterB'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = WHITE; ctx.globalAlpha = out3((t - 0.15) / 0.3); ctx.fillText(kit.wordmark, W / 2, 690); ctx.globalAlpha = 1;
    const L = s.l ??= layout(ctx, s.text, { face: 'InterX', max: 82, min: 46, width: W - 2 * M, lines: 3, marked: s.accent });
    words(ctx, L, M, 850, t - 0.2, { color: WHITE, accent: c.accent });
    const q = Math.max(0.01, back((t - 0.6) / 0.35)) * (1 + 0.025 * Math.sin(t * 6)); const y = 850 + L.height + 100;
    ctx.font = '48px InterB'; const tw = Math.min(W - 2 * M, ctx.measureText(s.cta).width + 110);
    ctx.save(); ctx.translate(M + tw / 2, y); ctx.scale(q, q); ctx.fillStyle = c.accent; box(ctx, -tw / 2, -58, tw, 116, 58); ctx.fill(); ctx.fillStyle = c.onAccent || WHITE; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.cta, 0, 3); ctx.restore();
    ctx.globalAlpha = out3((t - 0.9) / 0.3); ctx.font = '38px InterM'; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = 'rgba(255,255,255,0.82)'; ctx.fillText(kit.contact, M, y + 100); ctx.globalAlpha = 1;
  },
};

// ---------- Sound: a soft pulse, a rising note at each scene, a tick at each list row. 44.1 kHz mono.
function sound(scenes, total) {
  const SR = 44100; const a = new Float32Array(Math.ceil(total * SR));
  const tone = (at, f, len, v, dec, h = 0.3) => { const s = Math.round(at * SR); for (let i = 0; i < len * SR && s + i < a.length; i += 1) { const x = i / SR; a[s + i] += v * Math.exp(-dec * x) * (Math.sin(2 * Math.PI * f * x) + h * Math.sin(4 * Math.PI * f * x)) * Math.min(1, x / 0.004); } };
  const kick = (at) => { const s = Math.round(at * SR); for (let i = 0; i < 0.22 * SR && s + i < a.length; i += 1) { const x = i / SR; a[s + i] += 0.3 * Math.exp(-16 * x) * Math.sin(2 * Math.PI * (50 * x + 3.2 * (1 - Math.exp(-28 * x)))); } };
  const beat = 60 / 108; const roots = [130.81, 110, 174.61, 196]; const arp = [2, 3, 2.5, 4];
  for (let i = 0; i * beat < total - 0.3; i += 1) {
    const r = roots[Math.floor(i / 4) % 4];
    kick(i * beat); tone(i * beat, r, 0.5, 0.09, 6);
    tone((i + 0.5) * beat, r * arp[i % 4], 0.35, 0.055, 9);
  }
  let at = 0;
  for (const s of scenes) {
    tone(at, 523.25, 0.6, 0.11, 6); tone(at + 0.07, 783.99, 0.7, 0.09, 5);
    (s.items || []).forEach((_, i) => tone(at + 0.67 + i * 0.5, 1174.66, 0.25, 0.12, 18));
    at += s.d;
  }
  [523.25, 659.26, 783.99, 1046.5].forEach((f, i) => tone(at - scenes.at(-1).d + 0.5 + i * 0.08, f, 1.4, 0.09, 2.6));
  const b = Buffer.alloc(44 + a.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + a.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(a.length * 2, 40);
  for (let i = 0; i < a.length; i += 1) b.writeInt16LE(Math.round(Math.tanh(a[i] * 1.3 * Math.min(1, (a.length - i) / (SR * 0.6))) * 29000), 44 + i * 2);
  return b;
}

/** script: checked by reelProblems (reel-script.js). Writes the MP4 to file; returns its length in seconds. */
export async function renderReelFile(script, file) {
  registerFonts();
  const kit = brandKit(script.brand); const k = { ...kit, c: kit.colors };
  const logo = await loadImage(path.join(BRAND_ASSETS, kit.logoOnDark));
  const scenes = [];
  for (const s of script.scenes) {
    const x = { ...s, d: sceneLength(s), img: s.kind === 'end' ? logo : null };
    if (s.kind === 'product') {
      x.img = await loadImage(path.join(PRODUCT_DIR, `${s.product}.png`));
      const p = createCanvas(1, 1).getContext('2d'); p.drawImage(x.img, 0, 0, 1, 1, 0, 0, 1, 1); const [r, g, b, al] = p.getImageData(0, 0, 1, 1).data;
      x.paper = al < 200 ? WHITE : `rgb(${r},${g},${b})`;
    }
    scenes.push(x);
  }
  const total = scenes.reduce((n, s) => n + s.d, 0);
  const wav = `${file}.wav`; await fs.writeFile(wav, sound(scenes, total));
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-', '-i', wav,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-shortest', '-movflags', '+faststart', '-f', 'mp4', file], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = ''; ff.stderr.on('data', (x) => { err = (err + x).slice(-800); });
  const closed = new Promise((ok, no) => { ff.on('error', no); ff.on('close', (code) => (code === 0 ? ok() : no(new Error(`ffmpeg: ${err}`)))); });
  ff.stdin.on('error', () => {}); // the reason comes with "close"

  const canvas = createCanvas(W, H); const ctx = canvas.getContext('2d');
  const bg = ctx.createLinearGradient(0, 0, W * 0.5, H); bg.addColorStop(0, k.c.primary2); bg.addColorStop(0.55, k.c.primary); bg.addColorStop(1, k.c.primary);
  const starts = []; let at = 0; for (const s of scenes) { starts.push(at); at += s.d; }
  try {
    for (let f = 0; f < Math.round(total * FPS); f += 1) {
      const t = f / FPS; let i = starts.findLastIndex((x) => x <= t + 1e-6); i = Math.max(0, i);
      const s = scenes[i]; const u = t - starts[i];
      ctx.globalAlpha = 1; ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      DRAW[s.kind](ctx, k, s, u, s.d, s.img);
      ctx.globalAlpha = 1;
      // Small logo and how far along, on every scene but the last.
      if (s.kind !== 'end') { const h = 58; const w = h * logo.width / logo.height; ctx.drawImage(logo, M, 226, w, h); ctx.font = '40px InterB'; ctx.fillStyle = WHITE; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(kit.wordmark, M + w + 18, 226 + h / 2); }
      const bar = (W - 2 * M - (scenes.length - 1) * 10) / scenes.length;
      scenes.forEach((x, j) => { const px = M + j * (bar + 10); ctx.fillStyle = 'rgba(255,255,255,0.24)'; box(ctx, px, 180, bar, 8, 4); ctx.fill(); const p = clamp((t - starts[j]) / x.d); if (p > 0) { ctx.fillStyle = WHITE; box(ctx, px, 180, Math.max(8, bar * p), 8, 4); ctx.fill(); } });
      // A band of the accent colour passes over each change of scene.
      const e = Math.min(u < 0.16 && i ? (u + 0.16) / 0.32 : 2, s.d - u < 0.16 && i < scenes.length - 1 ? (0.16 - (s.d - u)) / 0.32 : 2);
      if (e <= 1) { const x = -1500 + e * 3000; ctx.fillStyle = k.c.accent; ctx.beginPath(); ctx.moveTo(x + 240, 0); ctx.lineTo(x + 1500, 0); ctx.lineTo(x + 1260, H); ctx.lineTo(x, H); ctx.closePath(); ctx.fill(); }
      if (!ff.stdin.write(canvas.data())) await Promise.race([once(ff.stdin, 'drain'), closed]);
    }
    ff.stdin.end();
    await closed;
  } finally { ff.kill(); await fs.rm(wav, { force: true }); }
  return total;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { os.setPriority(10); } catch { /* not allowed here */ }
  let json = ''; for await (const x of process.stdin) json += x;
  const seconds = await renderReelFile(JSON.parse(json), process.argv[2]);
  process.stdout.write(JSON.stringify({ seconds }));
}
