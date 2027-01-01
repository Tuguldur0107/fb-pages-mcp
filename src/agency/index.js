// Wires the content studio (poster team + approval queue) to the database, Meta and Telegram.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pool } from '../db.js';
import { config } from '../config.js';
import { publishPost, publishReel, checkScheduleWindow } from '../publish.js';
import { publicUrl } from '../media.js';
import { botNotify } from '../bot/index.js';
import { createDraftStore, createApprovals } from './drafts.js';
import { createOfficeStore } from './office.js';
import { createAutolog } from './autolog.js';

export const draftStore = createDraftStore(pool);
export const approvals = createApprovals({
  drafts: draftStore,
  publish: (pageId, p) => (p.videoUrl
    ? publishReel(pageId, { videoUrl: p.videoUrl, description: p.message, scheduledAt: p.scheduledAt })
    : publishPost(pageId, p)),
  checkWindow: checkScheduleWindow,
  notify: botNotify,
  adminUrl: config.baseUrl,
});

/** Saves PNG bytes under the public media folder and returns the https URL Meta can fetch. */
export async function savePoster(buf) {
  const file = path.join(config.mediaDir, `${crypto.randomUUID()}.png`);
  await fs.writeFile(file, buf);
  return publicUrl(file);
}

export const officeStore = createOfficeStore(pool);
export const autolog = createAutolog(officeStore);
