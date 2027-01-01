// What a server-made reel may hold, and how long each scene stays. Kept apart from the drawing so it can be
// checked before anything is drawn.
import { BRAND_KITS, PRODUCTS } from './brandkit.js';

export const SCENE_KINDS = ['hook', 'product', 'list', 'number', 'text', 'end'];
const LONGEST = 30; // seconds
const len = (s) => String(s || '').trim().length;

/** Seconds a scene needs to be read (about 19 characters a second), after its entrance. */
export function sceneLength(s) {
  const chars = len(s.text) + len(s.sub) + (s.items || []).reduce((n, x) => n + len(x), 0) + len(s.cta);
  const base = s.kind === 'list' ? 1.2 + (s.items || []).length * 0.35 : s.kind === 'end' ? 1.9 : 1;
  return Math.round(Math.max(s.kind === 'end' ? 3.2 : 2.3, Math.min(5.5, base + chars / 19)) * 30) / 30;
}
export const reelLength = (script) => script.scenes.reduce((n, s) => n + sceneLength(s), 0);

/** Problems with a script (empty when it can be drawn). */
export function reelProblems(r) {
  const p = [];
  if (!BRAND_KITS[r?.brand]) return ['brand'];
  const s = Array.isArray(r.scenes) ? r.scenes : [];
  if (s.length < 3 || s.length > 7) p.push('3-7 үзэгдэл байна');
  if (s[0]?.kind !== 'hook') p.push('эхний үзэгдэл hook байна');
  if (s.at(-1)?.kind !== 'end') p.push('сүүлийн үзэгдэл end байна');
  s.forEach((x, i) => {
    const at = `${i + 1}-р үзэгдэл`;
    if (!SCENE_KINDS.includes(x.kind)) { p.push(`${at}: төрөл буруу`); return; }
    if (!len(x.text)) p.push(`${at}: текст хоосон`);
    if (len(x.text) > 70) p.push(`${at}: текст 70 тэмдэгтээс урт (${len(x.text)})`);
    if (len(x.sub) > 110) p.push(`${at}: доод мөр 110 тэмдэгтээс урт`);
    if (x.kind === 'product' && !Object.hasOwn(PRODUCTS, x.product || '')) p.push(`${at}: бүтээгдэхүүний зураг алга`);
    if (x.kind === 'product' && r.brand !== 'chipmo') p.push(`${at}: бүтээгдэхүүний зураг зөвхөн Chipmo-д`);
    if (x.kind === 'list' && !((x.items || []).length >= 2 && x.items.length <= 4 && x.items.every((v) => len(v) && len(v) <= 48))) p.push(`${at}: 2-4 мөр, мөр бүр 48 тэмдэгтээс богино`);
    if (x.kind === 'number' && !(Number.isFinite(x.number?.value) && x.number.value > 0 && x.number.value < 1e9 && len(x.number.unit) <= 8)) p.push(`${at}: тоо буруу`);
    if (x.kind === 'end' && !(len(x.cta) && len(x.cta) <= 30)) p.push(`${at}: уриалга 30 тэмдэгтээс богино`);
  });
  if (!p.length && reelLength(r) > LONGEST) p.push(`нийт ${Math.round(reelLength(r))} секунд, ${LONGEST}-аас богино байна`);
  return p;
}
