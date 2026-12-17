// Startup check of the bot Pages: subscribed apps, Messenger profile, optional ice breakers.
import { PAGE_BRANDS } from './brands.js';

/** Parses BOT_ICE_BREAKERS: JSON object { "<pageId>": ["question", ...] }. */
export function parseIceBreakers(raw) {
  if (!raw) return {};
  const obj = JSON.parse(raw);
  const out = {};
  for (const [pageId, qs] of Object.entries(obj)) {
    if (!Array.isArray(qs) || qs.length > 4 || qs.some((q) => typeof q !== 'string' || !q.trim() || q.length > 80)) {
      throw new Error(`BOT_ICE_BREAKERS for ${pageId}: give up to 4 questions of at most 80 characters`);
    }
    out[pageId] = qs.map((q) => q.trim());
  }
  return out;
}

/**
 * Parses BOT_TAKE_THREADS_FROM: JSON object { "<pageId>": "<appId>" }. On startup the bot takes
 * control of that Page's recent threads that the given app controls (e.g. an old bot that is no
 * longer used), so their messages reach this app.
 */
export function parseTakeThreads(raw) {
  if (!raw) return {};
  const obj = JSON.parse(raw);
  const out = {};
  for (const [pageId, appId] of Object.entries(obj)) {
    if (!/^\d+$/.test(String(appId))) throw new Error(`BOT_TAKE_THREADS_FROM for ${pageId}: give the app id as digits`);
    out[pageId] = String(appId);
  }
  return out;
}

const currentQuestions = (profile) => (profile?.ice_breakers?.[0]?.call_to_actions || []).map((c) => c.question);

/**
 * On startup: log which apps are subscribed to each bot Page and its Messenger profile
 * (another app can take messages away from this one), and apply BOT_ICE_BREAKERS if set.
 */
export async function checkPages({ messenger, env = process.env, log = console.log }) {
  const myApp = String(env.FB_APP_ID || '');
  const takeFrom = parseTakeThreads(env.BOT_TAKE_THREADS_FROM);
  const takeLimit = Math.min(Number(env.BOT_TAKE_THREADS_LIMIT || 25), 100);
  const wanted = parseIceBreakers(env.BOT_ICE_BREAKERS);
  for (const pageId of Object.keys(PAGE_BRANDS)) {
    let d;
    try { d = await messenger.diagnose(pageId); } catch (e) { log(`[bot] page ${pageId}: skipped (${e.message})`); continue; }
    const apps = d.subscribed_apps ? d.subscribed_apps.map((a) => `${a.name} [${(a.fields || []).join(',')}]`).join('; ') : `error: ${d.subscribed_apps_error}`;
    const prof = d.messenger_profile || {};
    log(`[bot] page ${pageId} subscribed apps: ${apps || 'none'}`);
    log(`[bot] page ${pageId} ice breakers: ${JSON.stringify(currentQuestions(prof))}; greeting: ${JSON.stringify(prof.greeting || null)}; get_started: ${prof.get_started ? 'set' : 'none'}${d.messenger_profile_error ? `; profile error: ${d.messenger_profile_error}` : ''}`);
    if (messenger.recentThreads) {
      try {
        const threads = await messenger.recentThreads(pageId, takeFrom[pageId] ? takeLimit : 3);
        for (const [i, t] of threads.entries()) {
          const owner = t.owner_error ? `error: ${t.owner_error}` : (t.owner_app_id ? (t.owner_app_id === myApp ? `this app (${t.owner_app_id})` : `app ${t.owner_app_id}`) : 'none (page inbox)');
          if (i < 3) log(`[bot] page ${pageId} thread updated ${t.updated_time}: controlled by ${owner}`);
        }
        if (takeFrom[pageId] && messenger.takeThreadControl) {
          let taken = 0; let failed = 0;
          for (const t of threads) {
            if (!t.psid || t.owner_app_id !== takeFrom[pageId]) continue;
            try { await messenger.takeThreadControl(pageId, t.psid); taken += 1; }
            catch (e) { failed += 1; if (failed === 1) log(`[bot] page ${pageId} take control failed: ${e.message}`); }
          }
          log(`[bot] page ${pageId} took control of ${taken} thread(s) from app ${takeFrom[pageId]}${failed ? `, ${failed} failed` : ''}`);
        }
      } catch (e) { log(`[bot] page ${pageId} threads not read: ${e.message}`); }
    }
    if (wanted[pageId] && JSON.stringify(wanted[pageId]) !== JSON.stringify(currentQuestions(prof))) {
      try {
        await messenger.setIceBreakers(pageId, wanted[pageId]);
        log(`[bot] page ${pageId} ice breakers set to ${JSON.stringify(wanted[pageId])}`);
      } catch (e) { log(`[bot] page ${pageId} ice breakers not set: ${e.message}`); }
    }
  }
}
