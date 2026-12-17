// Small calculations for the dashboard, kept apart so they are easy to test.

export const LEAD_STATUSES = [
  ['new', 'Шинэ'],
  ['contacted', 'Холбогдсон'],
  ['quoted', 'Санал илгээсэн'],
  ['won', 'Борлуулалт болсон'],
  ['lost', 'Алдсан'],
];
export const LEAD_STATUS_KEYS = LEAD_STATUSES.map(([k]) => k);

/**
 * Staff response time after the bot handed a chat over.
 * rows: [{ conversation_id, asked, answered|null }]. Several handoffs in one chat before staff answer count once (the first).
 * Returns { answered, waiting, medianMin, avgMin, oldestWaitingMin }.
 */
export function responseStats(rows, now = Date.now()) {
  const seen = new Set();
  const answered = []; const waiting = [];
  for (const r of rows) {
    const key = `${r.conversation_id}:${r.answered ? new Date(r.answered).getTime() : 'open'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const asked = new Date(r.asked).getTime();
    if (r.answered) answered.push((new Date(r.answered).getTime() - asked) / 60_000);
    else waiting.push((now - asked) / 60_000);
  }
  const sorted = [...answered].sort((a, b) => a - b);
  const mid = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  return {
    answered: answered.length,
    waiting: waiting.length,
    medianMin: mid,
    avgMin: answered.length ? answered.reduce((a, b) => a + b, 0) / answered.length : null,
    oldestWaitingMin: waiting.length ? Math.max(...waiting) : null,
  };
}

/** "45 мин", "3.5 цаг", "2 өдөр" */
export function minutesLabel(m) {
  if (m === null || m === undefined) return '—';
  if (m < 60) return `${Math.max(0, Math.round(m))} мин`;
  if (m < 24 * 60) return `${(m / 60).toFixed(m < 600 ? 1 : 0)} цаг`;
  return `${(m / 1440).toFixed(1)} өдөр`;
}

/** "1,250,000₮" */
export const mnt = (v) => `${Math.round(Number(v) || 0).toLocaleString('en-US')}₮`;
