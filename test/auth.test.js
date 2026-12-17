import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, passwordProblem, createLoginLimiter } from '../src/admin/auth.js';

test('passwords are salted scrypt hashes', () => {
  const a = hashPassword('chipmo2026sales');
  const b = hashPassword('chipmo2026sales');
  assert.notEqual(a, b);
  assert.equal(verifyPassword('chipmo2026sales', a), true);
  assert.equal(verifyPassword('chipmo2026Sales', a), false);
  assert.equal(verifyPassword('x', 'garbage'), false);
  assert.match(passwordProblem('short1'), /10/);
  assert.match(passwordProblem('onlyletters'), /тоо/);
  assert.equal(passwordProblem('chipmo2026sales'), null);
});

test('limiter', () => {
  const l = createLoginLimiter({ max: 2, windowMs: 1000 });
  l.fail('ip'); assert.equal(l.blocked('ip'), false);
  l.fail('ip'); assert.equal(l.blocked('ip'), true);
  l.reset('ip'); assert.equal(l.blocked('ip'), false);
});
