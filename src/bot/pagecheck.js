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

const currentQuestions = (profile) => (profile?.ice_breakers?.[0]?.call_to_actions || []).map((c) => c.question);

/**
 * On startup: log which apps are subscribed to each bot Page and its Messenger profile
 * (another app can take messages away from this one), and apply BOT_ICE_BREAKERS if set.
 */
export async function checkPages({ messenger, env = process.env, log = console.log }) {
  const wanted = parseIceBreakers(env.BOT_ICE_BREAKERS);
  for (const pageId of Object.keys(PAGE_BRANDS)) {
    let d;
    try { d = await messenger.diagnose(pageId); } catch (e) { log(`[bot] page ${pageId}: skipped (${e.message})`); continue; }
    const apps = d.subscribed_apps ? d.subscribed_apps.map((a) => `${a.name} [${(a.fields || []).join(',')}]`).join('; ') : `error: ${d.subscribed_apps_error}`;
    const prof = d.messenger_profile || {};
    log(`[bot] page ${pageId} subscribed apps: ${apps || 'none'}`);
    log(`[bot] page ${pageId} ice breakers: ${JSON.stringify(currentQuestions(prof))}; greeting: ${JSON.stringify(prof.greeting || null)}; get_started: ${prof.get_started ? 'set' : 'none'}${d.messenger_profile_error ? `; profile error: ${d.messenger_profile_error}` : ''}`);
    if (wanted[pageId] && JSON.stringify(wanted[pageId]) !== JSON.stringify(currentQuestions(prof))) {
      try {
        await messenger.setIceBreakers(pageId, wanted[pageId]);
        log(`[bot] page ${pageId} ice breakers set to ${JSON.stringify(wanted[pageId])}`);
      } catch (e) { log(`[bot] page ${pageId} ice breakers not set: ${e.message}`); }
    }
  }
}
