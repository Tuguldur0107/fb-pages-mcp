// Postgres-backed store for the Messenger bot. The handler only uses these methods,
// so tests can swap in an in-memory store with the same shape.
export function createPgStore(pool) {
  const one = async (sql, args) => (await pool.query(sql, args)).rows[0];
  return {
    async enqueue(pageId, payload) {
      const r = await pool.query(
        `INSERT INTO jobs (kind, page_id, payload, run_at) VALUES ('bot_reply', $1, $2, now())
         ON CONFLICT ((payload->>'mid')) WHERE kind = 'bot_reply' DO NOTHING`,
        [pageId, payload],
      );
      return r.rowCount === 1;
    },
    async conversation(pageId, psid, brand) {
      return one(
        `INSERT INTO bot_conversations (page_id, psid, brand) VALUES ($1,$2,$3)
         ON CONFLICT (page_id, psid) DO UPDATE SET updated_at = now()
         RETURNING id::int AS id, page_id, psid, brand, status, paused_until`,
        [pageId, psid, brand],
      );
    },
    async getConversation(id) {
      return one(`SELECT id::int AS id, page_id, psid, brand, status, paused_until, updated_at FROM bot_conversations WHERE id=$1`, [id]);
    },
    async addMessage(convId, role, text, { mid = null, model = null, inputTokens = null, outputTokens = null } = {}) {
      const r = await pool.query(
        `INSERT INTO bot_messages (conversation_id, role, text, mid, model, input_tokens, output_tokens)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (mid) DO NOTHING`,
        [convId, role, text, mid, model, inputTokens, outputTokens],
      );
      return r.rowCount === 1;
    },
    async recentMessages(convId, n) {
      const { rows } = await pool.query(
        `SELECT role, text, created_at FROM bot_messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT $2`,
        [convId, n],
      );
      return rows.reverse();
    },
    async setStatus(convId, status, pausedUntil) {
      await pool.query(`UPDATE bot_conversations SET status=$2, paused_until=$3, updated_at=now() WHERE id=$1`, [convId, status, pausedUntil]);
    },
    async countUserMessagesSince(convId, since) {
      return Number((await one(`SELECT count(*) AS n FROM bot_messages WHERE conversation_id=$1 AND role='user' AND created_at > $2`, [convId, since])).n);
    },
    async countAiCallsSince(since) {
      return Number((await one(`SELECT count(*) AS n FROM bot_messages WHERE model IS NOT NULL AND created_at > $1`, [since])).n);
    },
    async hasMessageSince(convId, role, text, since) {
      return !!(await one(`SELECT 1 AS x FROM bot_messages WHERE conversation_id=$1 AND role=$2 AND text=$3 AND created_at > $4 LIMIT 1`, [convId, role, text, since]));
    },
    async lastUserMessageAt(convId) {
      return (await one(`SELECT max(created_at) AS t FROM bot_messages WHERE conversation_id=$1 AND role='user'`, [convId]))?.t || null;
    },
    async saveLead(l) {
      await pool.query(
        `INSERT INTO bot_leads (page_id, psid, brand, name, phone, company, need) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [l.pageId, l.psid, l.brand, l.name || null, l.phone || null, l.company || null, l.need || null],
      );
    },
    async assetGet(key) {
      return (await one(`SELECT attachment_id FROM bot_assets WHERE key=$1`, [key]))?.attachment_id || null;
    },
    async assetSet(key, attachmentId) {
      await pool.query(`INSERT INTO bot_assets (key, attachment_id) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET attachment_id=EXCLUDED.attachment_id`, [key, attachmentId]);
    },
    async listConversations({ pageId, status, limit }) {
      const { rows } = await pool.query(
        `SELECT c.id::int AS id, c.page_id, p.name AS page_name, c.psid, c.brand, c.status, c.paused_until, c.updated_at,
                (SELECT text FROM bot_messages m WHERE m.conversation_id=c.id ORDER BY id DESC LIMIT 1) AS last_message
         FROM bot_conversations c LEFT JOIN pages p ON p.id=c.page_id
         WHERE ($1::text IS NULL OR c.page_id=$1) AND ($2::text IS NULL OR c.status=$2)
         ORDER BY c.updated_at DESC LIMIT $3`,
        [pageId || null, status || null, limit],
      );
      return rows;
    },
    async deleteUserData(convId) {
      const c = await one(`SELECT page_id, psid FROM bot_conversations WHERE id=$1`, [convId]);
      if (!c) return null;
      const m = await pool.query(`DELETE FROM bot_messages WHERE conversation_id=$1`, [convId]);
      const l = await pool.query(`DELETE FROM bot_leads WHERE page_id=$1 AND psid=$2`, [c.page_id, c.psid]);
      await pool.query(`DELETE FROM jobs WHERE kind='bot_reply' AND payload->>'psid'=$1`, [c.psid]);
      await pool.query(`DELETE FROM bot_conversations WHERE id=$1`, [convId]);
      return { messages: m.rowCount, leads: l.rowCount };
    },
    /** Totals for the dashboard: since a time, and per day for the last N days. */
    async stats(since) {
      return one(
        `SELECT
           (SELECT count(*)::int FROM bot_messages WHERE role='user' AND created_at > $1) AS user_messages,
           (SELECT count(*)::int FROM bot_messages WHERE role='assistant' AND created_at > $1) AS bot_messages,
           (SELECT count(*)::int FROM bot_messages WHERE role='staff' AND created_at > $1) AS staff_messages,
           (SELECT count(*)::int FROM bot_messages WHERE model IS NOT NULL AND created_at > $1) AS ai_calls,
           (SELECT coalesce(sum(input_tokens),0)::bigint FROM bot_messages WHERE created_at > $1) AS input_tokens,
           (SELECT coalesce(sum(output_tokens),0)::bigint FROM bot_messages WHERE created_at > $1) AS output_tokens,
           (SELECT count(*)::int FROM bot_leads WHERE created_at > $1) AS leads,
           (SELECT count(DISTINCT conversation_id)::int FROM bot_messages WHERE role='user' AND created_at > $1) AS active_conversations,
           (SELECT count(*)::int FROM bot_conversations WHERE status='human') AS human_conversations`,
        [since],
      );
    },
    async usageByModel(since) {
      const { rows } = await pool.query(
        `SELECT model, count(*)::int AS calls, coalesce(sum(input_tokens),0)::bigint AS input_tokens,
                coalesce(sum(output_tokens),0)::bigint AS output_tokens
         FROM bot_messages WHERE model IS NOT NULL AND created_at > $1 GROUP BY model ORDER BY calls DESC`,
        [since],
      );
      return rows.map((r) => ({ ...r, input_tokens: Number(r.input_tokens), output_tokens: Number(r.output_tokens) }));
    },
    async daily(days, tzOffsetMinutes = 480) {
      const { rows } = await pool.query(
        `SELECT to_char(date_trunc('day', created_at + make_interval(mins => $2)), 'YYYY-MM-DD') AS day,
                count(*) FILTER (WHERE role='user')::int AS user_messages,
                count(*) FILTER (WHERE role='assistant')::int AS bot_messages,
                count(*) FILTER (WHERE model IS NOT NULL)::int AS ai_calls
         FROM bot_messages WHERE created_at > now() - make_interval(days => $1)
         GROUP BY 1 ORDER BY 1 DESC`,
        [days, tzOffsetMinutes],
      );
      return rows;
    },
    async listLeads({ brand, limit }) {
      const { rows } = await pool.query(
        `SELECT id::int AS id, page_id, psid, brand, name, phone, company, need, created_at FROM bot_leads
         WHERE ($1::text IS NULL OR brand=$1) ORDER BY id DESC LIMIT $2`,
        [brand || null, limit],
      );
      return rows;
    },
  };
}
