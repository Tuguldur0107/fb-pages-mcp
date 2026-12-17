import test from 'node:test';
import assert from 'node:assert/strict';

import { checkPages, parseIceBreakers } from '../src/bot/pagecheck.js';

test('parseIceBreakers validates input', () => {
  assert.deepEqual(parseIceBreakers(''), {});
  assert.deepEqual(parseIceBreakers('{"1":[" A? "]}'), { 1: ['A?'] });
  assert.throws(() => parseIceBreakers('{"1":["a","b","c","d","e"]}'));
});

test('checkPages logs apps and sets ice breakers only when they differ', async () => {
  const logs = [];
  const set = [];
  const messenger = {
    async diagnose(pageId) {
      if (pageId === '103941191433888') {
        return { subscribed_apps: [{ name: 'pages-mcp', fields: ['messages'] }, { name: 'Old bot', fields: ['messages'] }],
          messenger_profile: { ice_breakers: [{ call_to_actions: [{ question: 'Хуучин?' }] }] } };
      }
      throw new Error('page not connected');
    },
    async setIceBreakers(pageId, qs) { set.push([pageId, qs]); },
  };
  await checkPages({ messenger, env: { BOT_ICE_BREAKERS: '{"103941191433888":["Шинэ?"]}' }, log: (l) => logs.push(l) });
  assert.ok(logs.some((l) => l.includes('Old bot [messages]')));
  assert.ok(logs.some((l) => l.includes('"Хуучин?"')));
  assert.deepEqual(set, [['103941191433888', ['Шинэ?']]]);
  assert.ok(logs.some((l) => l.includes('skipped (page not connected)')));
});

test('checkPages logs who controls the latest threads', async () => {
  const logs = [];
  const messenger = {
    async diagnose() { return { subscribed_apps: [], messenger_profile: {} }; },
    async recentThreads(pageId) {
      if (pageId !== '103941191433888') return [];
      return [
        { updated_time: 't1', psid: '1', owner_app_id: '940962528621484' },
        { updated_time: 't2', psid: '2', owner_app_id: '1705417237915981' },
        { updated_time: 't3', psid: '3', owner_app_id: '' },
      ];
    },
  };
  await checkPages({ messenger, env: { FB_APP_ID: '1705417237915981' }, log: (l) => logs.push(l) });
  assert.ok(logs.some((l) => l.includes('t1: controlled by app 940962528621484')));
  assert.ok(logs.some((l) => l.includes('t2: controlled by this app')));
  assert.ok(logs.some((l) => l.includes('t3: controlled by none (page inbox)')));
  assert.ok(!logs.some((l) => l.includes('psid')));
});

test('checkPages takes control only of threads owned by the named app on the named page', async () => {
  const logs = [];
  const taken = [];
  const messenger = {
    async diagnose() { return { subscribed_apps: [], messenger_profile: {} }; },
    async recentThreads(pageId, limit) {
      if (pageId !== '103941191433888') return [{ updated_time: 'x', psid: '9', owner_app_id: '940962528621484' }];
      assert.equal(limit, 25);
      return [
        { updated_time: 't1', psid: '1', owner_app_id: '940962528621484' },
        { updated_time: 't2', psid: '2', owner_app_id: '1705417237915981' },
        { updated_time: 't3', psid: '3', owner_app_id: '' },
        { updated_time: 't4', psid: '4', owner_app_id: '940962528621484' },
      ];
    },
    async takeThreadControl(pageId, psid) { taken.push([pageId, psid]); },
  };
  await checkPages({ messenger, env: { FB_APP_ID: '1705417237915981', BOT_TAKE_THREADS_FROM: '{"103941191433888":"940962528621484"}' }, log: (l) => logs.push(l) });
  assert.deepEqual(taken, [['103941191433888', '1'], ['103941191433888', '4']]);
  assert.ok(logs.some((l) => l.includes('took control of 2 thread(s) from app 940962528621484')));
});
