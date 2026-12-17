// Attachments sent with automatic replies: the 11 built-in Bizpro price images ("bizpro:N")
// and files uploaded in /admin, kept in Postgres so they survive redeploys ("file:ID").
import path from 'node:path';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const PRICE_IMAGE_COUNT = 11;
export const MAX_ATTACHMENTS = 15;
export const MAX_FILE_BYTES = 8 * 1024 * 1024; // Messenger allows 25 MB; kept small because files live in the database

export const BIZPRO_ALL = Array.from({ length: PRICE_IMAGE_COUNT }, (_, i) => `bizpro:${i + 1}`);

const REF = /^(bizpro:(?:[1-9]|1[01])|file:[1-9]\d{0,9})$/;

/** Keeps valid refs, in order, without repeats, at most MAX_ATTACHMENTS. */
export function cleanRefs(list) {
  const arr = Array.isArray(list) ? list : (list === undefined || list === null || list === '' ? [] : [list]);
  return [...new Set(arr.map((x) => String(x).trim()).filter((x) => REF.test(x)))].slice(0, MAX_ATTACHMENTS);
}

export const bizproPath = (assetsDir, n) => path.join(assetsDir, 'bizpro', `chipmo-une-sanal-${String(n).padStart(2, '0')}.png`);
export const bizproUrl = (n) => `/media/bizpro/chipmo-une-sanal-${String(n).padStart(2, '0')}.png`;

// What a file really is, from its first bytes; the browser's type is not trusted.
export function sniff(bytes) {
  const b = Buffer.from(bytes.subarray(0, 8));
  if (b.length >= 8 && b.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', kind: 'image', ext: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', kind: 'image', ext: 'jpg' };
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return { mime: 'image/gif', kind: 'image', ext: 'gif' };
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', kind: 'file', ext: 'pdf' };
  return null;
}

/** Checks an upload. Returns { error } or { name, mime, kind, size, sha1 }. */
export function checkUpload(bytes, rawName) {
  if (!bytes?.length) return { error: 'Файл хоосон байна.' };
  if (bytes.length > MAX_FILE_BYTES) return { error: `Файл ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB-аас том байна.` };
  const t = sniff(bytes);
  if (!t) return { error: 'Зөвхөн PNG, JPG, GIF зураг эсвэл PDF оруулна.' };
  let name = String(rawName || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().slice(0, 100) || `file.${t.ext}`;
  if (!name.toLowerCase().endsWith(`.${t.ext}`) && !(t.ext === 'jpg' && /\.jpe?g$/i.test(name))) name = `${name}.${t.ext}`;
  return { name, mime: t.mime, kind: t.kind, size: bytes.length, sha1: crypto.createHash('sha1').update(bytes).digest('hex') };
}

/**
 * Sends refs in order. Missing files are skipped. Returns how many went out.
 * messenger.sendImageFile(page, psid, path) for built-ins, messenger.sendBytes(page, psid, file) for uploads.
 */
export async function sendRefs({ refs, store, messenger, assetsDir, pageId, psid }) {
  let sent = 0;
  for (const ref of refs) {
    const [kind, id] = ref.split(':');
    if (kind === 'bizpro') {
      await messenger.sendImageFile(pageId, psid, bizproPath(assetsDir, Number(id)));
      sent++;
    } else if (kind === 'file') {
      const f = await store.getFile(Number(id));
      if (!f) continue;
      await messenger.sendBytes(pageId, psid, f);
      sent++;
    }
  }
  return sent;
}

export async function readBizpro(assetsDir, n) {
  return readFile(bizproPath(assetsDir, n));
}
