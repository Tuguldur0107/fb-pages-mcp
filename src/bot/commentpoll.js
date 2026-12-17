// Comments without the webhook: every few minutes, reads the newest comments on the price-offer pages'
// latest posts and reels and queues the new ones exactly as the "feed" webhook would. Meta sends that webhook
// only in some cases (for an app in Development mode, only for people with a role on the app), so this keeps
// comment replies working either way. Repeats are harmless: the queue drops a second job with the same mid,
// and the handler skips a comment that was already answered.

export function startCommentPoller({ listPages, brandForPage, messenger, settings, enqueue, kick, intervalMs, lookbackMs = 10 * 60_000, now = () => Date.now() }) {
  const since = new Map(); // page id -> newest comment time already seen
  const start = now() - lookbackMs; // after a restart, pick up what came in while the server was down
  let busy = false;

  async function tick() {
    if (busy) return 0;
    busy = true;
    let queued = 0;
    try {
      const cfg = await settings.autoReply();
      if (!cfg.comments) return 0;
      const pages = (await listPages()).filter((p) => brandForPage(p.id)?.priceOffer);
      for (const p of pages) {
        const after = since.get(p.id) ?? start;
        let list;
        try { list = await messenger.recentComments(p.id); } catch (e) {
          console.error('[bot/comments] reading comments failed for page', p.id, e.message);
          continue;
        }
        let newest = after;
        for (const c of list) {
          const t = Date.parse(c.created_time);
          if (!(t > after)) continue;
          newest = Math.max(newest, t);
          if (!c.from_id || c.from_id === String(p.id)) continue; // the Page's own comments
          const ok = await enqueue(p.id, {
            type: 'comment', page_id: String(p.id), mid: `comment:${c.comment_id}`, comment_id: c.comment_id,
            post_id: c.post_id, parent_id: c.parent_id || null, from_id: c.from_id, text: c.text || '', ts: c.created_time, via: 'poll',
          });
          if (ok) queued++;
        }
        since.set(p.id, newest);
      }
      if (queued) { console.log(`[bot/comments] ${queued} new comment(s) found by polling`); kick?.(); }
    } catch (e) {
      console.error('[bot/comments] poll failed', e.message);
    } finally {
      busy = false;
    }
    return queued;
  }

  const timer = intervalMs > 0 ? setInterval(tick, intervalMs) : null;
  timer?.unref?.();
  return { tick, stop: () => timer && clearInterval(timer) };
}
