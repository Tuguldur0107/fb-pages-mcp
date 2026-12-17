import test from 'node:test';
import assert from 'node:assert/strict';
import { startCommentPoller } from '../src/bot/commentpoll.js';

const T0 = Date.parse('2026-12-17T08:00:00Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString().replace('.000Z', '+0000');

function setup({ comments = true } = {}) {
  const jobs = [];
  const seen = new Set();
  let list = [];
  const poller = startCommentPoller({
    listPages: async () => [{ id: 'P1' }, { id: 'E1' }],
    brandForPage: (id) => (id === 'P1' ? { priceOffer: true } : { priceOffer: false }),
    messenger: { async recentComments(pageId) { assert.equal(pageId, 'P1', 'only price-offer pages are read'); return list; } },
    settings: { async autoReply() { return { comments }; } },
    enqueue: async (pageId, ev) => { if (seen.has(ev.mid)) return false; seen.add(ev.mid); jobs.push(ev); return true; },
    intervalMs: 0, lookbackMs: 10 * 60_000, now: () => T0,
  });
  return { jobs, poller, set: (l) => { list = l; } };
}

test('comment polling: new comments are queued like webhook events, once each', async () => {
  const t = setup();
  t.set([
    { comment_id: 'p_1', post_id: 'P1_9', from_id: 'U1', text: 'үнэ', created_time: at(1) },
    { comment_id: 'p_0', post_id: 'P1_9', from_id: 'U2', text: 'old', created_time: at(-30) },
    { comment_id: 'p_2', post_id: 'P1_9', from_id: 'U3', text: 'during deploy', created_time: at(-5) },
    { comment_id: 'p_3', post_id: 'P1_9', from_id: 'P1', text: 'page itself', created_time: at(2) },
  ]);
  assert.equal(await t.poller.tick(), 2);
  assert.deepEqual(t.jobs.map((j) => j.comment_id).sort(), ['p_1', 'p_2'], 'older than the lookback and the Page own comment are skipped');
  assert.deepEqual(Object.keys(t.jobs[0]).sort(), ['comment_id', 'from_id', 'mid', 'page_id', 'parent_id', 'post_id', 'text', 'ts', 'type', 'via'].sort());
  assert.equal(t.jobs[0].type, 'comment');
  assert.equal(t.jobs[0].mid, `comment:${t.jobs[0].comment_id}`);
  assert.equal(await t.poller.tick(), 0, 'nothing new the second time');
  t.set([{ comment_id: 'p_4', post_id: 'P1_8', parent_id: 'p_1', from_id: 'U4', text: 'reply', created_time: at(3) }]);
  assert.equal(await t.poller.tick(), 1);
  assert.equal(t.jobs.at(-1).parent_id, 'p_1');
});

test('comment polling does nothing while comment replies are off', async () => {
  const t = setup({ comments: false });
  t.set([{ comment_id: 'p_1', post_id: 'P1_9', from_id: 'U1', text: 'x', created_time: at(1) }]);
  assert.equal(await t.poller.tick(), 0);
  assert.equal(t.jobs.length, 0);
});
