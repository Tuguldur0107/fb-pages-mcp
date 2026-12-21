// Burned-in Mongolian subtitles for reels: each line is drawn as a transparent PNG (white text on a
// dark rounded box) that compose_video lays over the video for its time span. Most people watch
// reels muted, so the message must be readable without sound.
import { createCanvas } from '@napi-rs/canvas';
import { registerFonts } from './poster.js';

export const SUBTITLE_WIDTH = 960;
const SIZE = 54;
const PAD = 26;
const LINE = Math.round(SIZE * 1.25);

function wrap(ctx, text, width) {
  const out = [];
  let line = '';
  for (const word of String(text).trim().split(/\s+/).filter(Boolean)) {
    const t = line ? `${line} ${word}` : word;
    if (ctx.measureText(t).width <= width || !line) line = t;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out;
}

/** PNG buffer for one subtitle (at most 3 lines; longer text is an error so the copywriter splits it). */
export async function renderSubtitle(text, { box = 'rgba(20,34,59,0.82)', color = '#FFFFFF' } = {}) {
  registerFonts();
  const probe = createCanvas(10, 10).getContext('2d');
  probe.font = `${SIZE}px InterS`;
  const lines = wrap(probe, text, SUBTITLE_WIDTH - PAD * 2);
  if (!lines.length) throw new Error('Subtitle text is empty.');
  if (lines.length > 3) throw new Error(`Subtitle is too long for the screen (${lines.length} lines): split "${String(text).slice(0, 40)}…" into shorter parts.`);
  const w = Math.min(SUBTITLE_WIDTH, Math.ceil(Math.max(...lines.map((l) => probe.measureText(l).width)) + PAD * 2));
  const h = lines.length * LINE + PAD * 2 - (LINE - SIZE);
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = box;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 22);
  ctx.fill();
  ctx.font = `${SIZE}px InterS`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, w / 2, PAD + i * LINE));
  return c.encode('png');
}

/** Problems with a subtitle list: times in order, inside the video, no overlaps. */
export function subtitleProblems(subs) {
  const p = [];
  let last = 0;
  for (const [i, s] of subs.entries()) {
    if (!(s.end > s.start)) p.push(`subtitle ${i + 1}: end must be after start`);
    if (s.start < last - 0.01) p.push(`subtitle ${i + 1}: overlaps the one before`);
    last = s.end;
  }
  return p;
}
