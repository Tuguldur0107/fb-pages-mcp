// Passwords for dashboard staff accounts (scrypt) and a small login rate limit.
import crypto from 'node:crypto';

const N = 16384;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32, { N });
  return ['scrypt', salt.toString('base64'), hash.toString('base64')].join(':');
}

export function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split(':');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(password), Buffer.from(salt, 'base64'), want.length, { N });
  return crypto.timingSafeEqual(want, got);
}

/** At least 10 characters, with a letter and a digit. Returns an error text or null. */
export function passwordProblem(p) {
  const s = String(p || '');
  if (s.length < 10) return 'Нууц үг 10-аас доошгүй тэмдэгттэй байна.';
  if (!/\d/.test(s) || !/[^\d\s]/.test(s)) return 'Нууц үгэнд үсэг, тоо хоёулаа орно.';
  return null;
}

/** Allows `max` failed tries per key in `windowMs`. */
export function createLoginLimiter({ max = 10, windowMs = 15 * 60_000 } = {}) {
  const fails = new Map();
  const live = (k) => (fails.get(k) || []).filter((t) => Date.now() - t < windowMs);
  return {
    blocked: (k) => live(k).length >= max,
    fail: (k) => { const l = live(k); l.push(Date.now()); fails.set(k, l); },
    reset: (k) => fails.delete(k),
  };
}
