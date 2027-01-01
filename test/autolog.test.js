import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutolog } from '../src/agency/autolog.js';

test('autolog: compose and submit move the video, composer and critic desks; errors never throw', async () => {
  const calls = [];
  const log = createAutolog({ async setStatus(agent, v) { calls.push([agent, v.status, v.task, v.draftId ?? null]); } });
  await log.composeStarted(4);
  await log.composeDone('https://x/a.mp4');
  await log.submitted({ id: 25, critic: { score: 8 } }, { reel: true });
  await log.submitted({ id: 26, critic: { score: 7.5 } }, { reel: false });
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['video', 'working'], ['video', 'done'], ['video', 'done'], ['critic', 'done'], ['composer', 'done'], ['critic', 'done']]);
  assert.match(calls[0][2], /4 клип/);
  assert.match(calls[2][2], /Reel #25/);
  assert.equal(calls[2][3], 25);
  assert.match(calls[5][2], /7\.5\/10/);

  const broken = createAutolog({ async setStatus() { throw new Error('db down'); } });
  await broken.composeStarted(1);
  await broken.composeFailed('ffmpeg');
  await broken.submitted({ id: 1 }, { reel: true });
});
