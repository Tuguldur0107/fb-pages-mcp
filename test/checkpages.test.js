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
