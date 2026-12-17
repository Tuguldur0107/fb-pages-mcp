import test from 'node:test';
import assert from 'node:assert/strict';
import { responseStats, minutesLabel, mnt } from '../src/bot/metrics.js';

test('staff response stats: median, waiting, repeated handoffs counted once', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');
  const at = (m) => new Date(now - m * 60_000);
  const s = responseStats([
    { conversation_id: 1, asked: at(100), answered: at(90) }, // 10 min
    { conversation_id: 2, asked: at(80), answered: at(50) }, // 30 min
    { conversation_id: 2, asked: at(70), answered: at(50) }, // same answer, counted once
    { conversation_id: 3, asked: at(60), answered: at(0) }, // 60 min
    { conversation_id: 4, asked: at(45), answered: null },
    { conversation_id: 4, asked: at(20), answered: null },
  ], now);
  assert.equal(s.answered, 3);
  assert.equal(s.medianMin, 30);
  assert.equal(Math.round(s.avgMin), 33);
  assert.equal(s.waiting, 1);
  assert.equal(s.oldestWaitingMin, 45);
  assert.deepEqual(responseStats([]), { answered: 0, waiting: 0, medianMin: null, avgMin: null, oldestWaitingMin: null });
});

test('labels', () => {
  assert.equal(minutesLabel(null), '—');
  assert.equal(minutesLabel(12.4), '12 мин');
  assert.equal(minutesLabel(90), '1.5 цаг');
  assert.equal(minutesLabel(3000), '2.1 өдөр');
  assert.equal(mnt(1250000), '1,250,000₮');
});
