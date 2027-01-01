// Postgres-backed store for the Messenger bot. The handler only uses these methods,
// so tests can swap in an in-memory store with the same shape.
// Every AI call that costs money: the Messenger bot's and the agency agents'.
const AI_USAGE = `(SELECT model, input_tokens, output_tokens, created_at FROM bot_messages WHERE model IS NOT NULL
         UNION ALL SELECT model, input_tokens, output_tokens, created_at FROM agency_ai_usage) AS u`;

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
    async addMessage(convId, role, text, { mid = null, model = null, inputTokens = null, outputTokens = null, author = null } = {}) {
      const r = await pool.query(
        `INSERT INTO bot_messages (conversation_id, role, text, mid, model, input_tokens, output_tokens, author)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (mid) DO NOTHING`,
        [convId, role, text, mid, model, inputTokens, outputTokens, author],
      );
      return r.rowCount === 1;
    },
    async recentMessages(convId, n) {
      const { rows } = await pool.query(
        `SELECT role, text, author, created_at FROM bot_messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT $2`,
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
    /** This person's newest lead that is not won or lost. */
    async openLead(pageId, psid) {
      return (await one(
        `SELECT id::int AS id, name, phone, company, need FROM bot_leads
         WHERE page_id=$1 AND psid=$2 AND status NOT IN ('won','lost') ORDER BY id DESC LIMIT 1`,
        [pageId, psid],
      )) || null;
    },
    /** Adds what the customer said later; empty values keep what is there. Status, value and note stay as staff set them. */
    async extendLead(id, { name, phone, company, need }) {
      await pool.query(
        `UPDATE bot_leads SET name=coalesce($2,name), phone=coalesce($3,phone), company=coalesce($4,company), need=coalesce($5,need), updated_at=now() WHERE id=$1`,
        [id, name || null, phone || null, company || null, need || null],
      );
    },
    /**
     * Corrects a lead's details by hand. Only the fields given change; status, value, note and updated_at (which
     * times the follow-up) stay. An open follow-up suggestion showing the old name or company gets the new one.
     */
    async correctLead(id, { name, phone, company, need }) {
      const old = await one(`SELECT name, company FROM bot_leads WHERE id=$1`, [id]);
      if (!old) return null;
      const lead = await one(
        `UPDATE bot_leads SET name=coalesce($2,name), phone=coalesce($3,phone), company=coalesce($4,company), need=coalesce($5,need)
         WHERE id=$1 RETURNING id::int AS id, name, phone, company, need, status`,
        [id, name || null, phone || null, company || null, need || null],
      );
      for (const k of ['name', 'company']) {
        if (!old[k] || old[k] === lead[k]) continue;
        await pool.query(
          `UPDATE agency_suggestions SET title=replace(title,$2,$3), body=replace(body,$2,$3) WHERE ref=$1 AND status='pending'`,
          [`lead:${id}`, old[k], lead[k]],
        );
      }
      return lead;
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
      await pool.query(`DELETE FROM bot_events WHERE conversation_id=$1`, [convId]);
      const m = await pool.query(`DELETE FROM bot_messages WHERE conversation_id=$1`, [convId]);
      const l = await pool.query(`DELETE FROM bot_leads WHERE page_id=$1 AND psid=$2`, [c.page_id, c.psid]);
      await pool.query(`DELETE FROM jobs WHERE kind='bot_reply' AND payload->>'psid'=$1`, [c.psid]);
      await pool.query(`DELETE FROM bot_conversations WHERE id=$1`, [convId]);
      return { messages: m.rowCount, leads: l.rowCount };
    },
    /** Totals for the dashboard: since a time, and per day for the last N days. */
    async stats(since, until = null) {
      return one(
        `SELECT
           (SELECT count(*)::int FROM bot_messages WHERE role='user' AND created_at > $1 AND created_at <= coalesce($2, now())) AS user_messages,
           (SELECT count(*)::int FROM bot_messages WHERE role='assistant' AND created_at > $1 AND created_at <= coalesce($2, now())) AS bot_messages,
           (SELECT count(*)::int FROM bot_messages WHERE role='staff' AND created_at > $1 AND created_at <= coalesce($2, now())) AS staff_messages,
           (SELECT count(*)::int FROM bot_messages WHERE model IS NOT NULL AND created_at > $1 AND created_at <= coalesce($2, now())) AS ai_calls,
           (SELECT coalesce(sum(input_tokens),0)::bigint FROM bot_messages WHERE created_at > $1 AND created_at <= coalesce($2, now())) AS input_tokens,
           (SELECT coalesce(sum(output_tokens),0)::bigint FROM bot_messages WHERE created_at > $1 AND created_at <= coalesce($2, now())) AS output_tokens,
           (SELECT count(*)::int FROM bot_leads WHERE created_at > $1 AND created_at <= coalesce($2, now())) AS leads,
           (SELECT count(DISTINCT conversation_id)::int FROM bot_messages WHERE role='user' AND created_at > $1 AND created_at <= coalesce($2, now())) AS active_conversations,
           (SELECT count(*)::int FROM bot_conversations WHERE status='human') AS human_conversations`,
        [since, until],
      );
    },
    async usageByModel(since, until = null) {
      const { rows } = await pool.query(
        `SELECT model, count(*)::int AS calls, coalesce(sum(input_tokens),0)::bigint AS input_tokens,
                coalesce(sum(output_tokens),0)::bigint AS output_tokens
         FROM ${AI_USAGE} WHERE created_at > $1 AND created_at <= coalesce($2, now())
         GROUP BY model ORDER BY calls DESC`,
        [since, until],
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
    /** Per day and model token totals, for the cost chart. */
    async dailyUsage(days, tzOffsetMinutes = 480) {
      const { rows } = await pool.query(
        `SELECT to_char(date_trunc('day', created_at + make_interval(mins => $2)), 'YYYY-MM-DD') AS day, model,
                coalesce(sum(input_tokens),0)::bigint AS input_tokens, coalesce(sum(output_tokens),0)::bigint AS output_tokens
         FROM ${AI_USAGE} WHERE created_at > now() - make_interval(days => $1)
         GROUP BY 1, 2 ORDER BY 1`,
        [days, tzOffsetMinutes],
      );
      return rows.map((r) => ({ ...r, input_tokens: Number(r.input_tokens), output_tokens: Number(r.output_tokens) }));
    },
    async addEvent(convId, kind, { question = null, detail = null } = {}) {
      await pool.query(`INSERT INTO bot_events (conversation_id, kind, question, detail) VALUES ($1,$2,$3,$4)`, [convId, kind, question, detail]);
    },
    async hasEventSince(kind, since) {
      return !!(await one(`SELECT 1 AS x FROM bot_events WHERE kind=$1 AND created_at > $2 LIMIT 1`, [kind, since]));
    },
    async listEvents({ kinds, resolved = false, brand = null, limit = 100 }) {
      const { rows } = await pool.query(
        `SELECT e.id::int AS id, e.conversation_id::int AS conversation_id, e.kind, e.question, e.detail, e.resolved_at, e.created_at,
                c.brand, c.page_id, p.name AS page_name
         FROM bot_events e LEFT JOIN bot_conversations c ON c.id=e.conversation_id LEFT JOIN pages p ON p.id=c.page_id
         WHERE e.kind = ANY($1) AND (e.resolved_at IS NOT NULL) = $2 AND ($3::text IS NULL OR c.brand=$3)
         ORDER BY e.id DESC LIMIT $4`,
        [kinds, resolved, brand, limit],
      );
      return rows;
    },
    async resolveEvent(id) {
      return (await pool.query(`UPDATE bot_events SET resolved_at=now() WHERE id=$1 AND resolved_at IS NULL`, [id])).rowCount === 1;
    },
    async reopenEvent(id) {
      return (await pool.query(`UPDATE bot_events SET resolved_at=NULL WHERE id=$1 AND resolved_at IS NOT NULL`, [id])).rowCount === 1;
    },
    async getEvent(id) {
      return one(
        `SELECT e.id::int AS id, e.conversation_id::int AS conversation_id, e.kind, e.question, e.detail, e.resolved_at, e.created_at, c.brand
         FROM bot_events e LEFT JOIN bot_conversations c ON c.id=e.conversation_id WHERE e.id=$1`,
        [id],
      );
    },
    async getSetting(key) {
      return (await one(`SELECT value FROM bot_settings WHERE key=$1`, [key]))?.value ?? null;
    },
    async setSetting(key, value) {
      await pool.query(`INSERT INTO bot_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [key, JSON.stringify(value)]);
    },
    /** True if this comment, or another comment by the same person on the same post, already got a reply. */
    // Already answered: this comment, this person on this post, or (with since) this person on any post since then.
    async commentReplied({ commentId, pageId, postId, fromId, since = null }) {
      return !!(await one(
        `SELECT 1 AS x FROM bot_comment_replies WHERE comment_id=$1 OR (page_id=$2 AND from_id=$4 AND (post_id=$3 OR ($5::timestamptz IS NOT NULL AND created_at > $5))) LIMIT 1`,
        [commentId, pageId, postId || '', fromId || '', since],
      ));
    },
    async saveCommentReply({ commentId, pageId, postId, fromId, psid }) {
      const r = await pool.query(
        `INSERT INTO bot_comment_replies (comment_id, page_id, post_id, from_id, psid) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [commentId, pageId, postId || null, fromId || null, psid || null],
      );
      return r.rowCount === 1;
    },
    async listLeads({ brand = null, status = null, limit = 500 }) {
      const { rows } = await pool.query(
        `SELECT l.id::int AS id, l.page_id, l.psid, l.brand, l.name, l.phone, l.company, l.need, l.status, l.value_mnt::float AS value_mnt,
                l.note, l.created_at, l.updated_at, c.id::int AS conversation_id
         FROM bot_leads l LEFT JOIN bot_conversations c ON c.page_id=l.page_id AND c.psid=l.psid
         WHERE ($1::text IS NULL OR l.brand=$1) AND ($2::text IS NULL OR l.status=$2) ORDER BY l.id DESC LIMIT $3`,
        [brand, status, limit],
      );
      return rows;
    },
    async updateLead(id, { status, valueMnt, note }) {
      const r = await pool.query(
        `UPDATE bot_leads SET status=$2, value_mnt=$3, note=$4, updated_at=now() WHERE id=$1`,
        [id, status, valueMnt ?? null, note ?? null],
      );
      return r.rowCount === 1;
    },
    /** Lead counts per status, and the value of won deals. */
    async leadFunnel(brand = null) {
      const { rows } = await pool.query(
        `SELECT status, count(*)::int AS n, coalesce(sum(value_mnt),0)::float AS value FROM bot_leads
         WHERE ($1::text IS NULL OR brand=$1) GROUP BY status`,
        [brand],
      );
      return rows;
    },
    /** Handoffs since a time and when staff first answered each (null = still waiting). */
    async handoffAnswers(since) {
      const { rows } = await pool.query(
        `SELECT e.conversation_id::int AS conversation_id, e.created_at AS asked,
                (SELECT min(m.created_at) FROM bot_messages m WHERE m.conversation_id=e.conversation_id AND m.role='staff' AND m.created_at > e.created_at) AS answered
         FROM bot_events e WHERE e.kind IN ('handoff','cap') AND e.conversation_id IS NOT NULL AND e.created_at > $1 ORDER BY e.created_at`,
        [since],
      );
      return rows;
    },
    // ---------- Dashboard accounts and audit log ----------
    async listUsers() {
      const { rows } = await pool.query(`SELECT id::int AS id, username, name, role, active, pending, fb_id, created_at, last_login_at FROM admin_users ORDER BY pending DESC, active DESC, name`);
      return rows;
    },
    async getUser(id) {
      return one(`SELECT id::int AS id, username, name, role, active FROM admin_users WHERE id=$1`, [id]);
    },
    async getUserForLogin(username) {
      return one(`SELECT id::int AS id, username, name, role, active, password_hash FROM admin_users WHERE lower(username)=lower($1)`, [username]);
    },
    async createUser({ username, name, passwordHash, role }) {
      return one(`INSERT INTO admin_users (username, name, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (username) DO NOTHING RETURNING id::int AS id`, [username, name, passwordHash, role]);
    },
    async updateUser(id, { name, role, active, passwordHash }) {
      const r = await pool.query(
        `UPDATE admin_users SET name=coalesce($2,name), role=coalesce($3,role), active=coalesce($4,active), password_hash=coalesce($5,password_hash) WHERE id=$1`,
        [id, name ?? null, role ?? null, active ?? null, passwordHash ?? null],
      );
      return r.rowCount === 1;
    },
    async getUserByFb(fbId) {
      return one(`SELECT id::int AS id, username, name, role, active, pending FROM admin_users WHERE fb_id=$1`, [String(fbId)]);
    },
    // A first Facebook login: an inactive staff account that waits for the owner.
    async requestFbUser({ fbId, name }) {
      return one(
        `INSERT INTO admin_users (username, name, password_hash, role, active, pending, fb_id) VALUES ($1,$2,NULL,'staff',FALSE,TRUE,$3)
         ON CONFLICT DO NOTHING RETURNING id::int AS id`,
        [`fb_${fbId}`, name, String(fbId)],
      );
    },
    async decideUser(id, { approve, role }) {
      const r = await pool.query(`UPDATE admin_users SET pending=FALSE, active=$2, role=coalesce($3,role) WHERE id=$1 AND pending`, [id, !!approve, role ?? null]);
      return r.rowCount === 1;
    },
    async touchLogin(id) {
      await pool.query(`UPDATE admin_users SET last_login_at=now() WHERE id=$1`, [id]);
    },
    async audit({ userId, userName, action, target = null, detail = null }) {
      await pool.query(`INSERT INTO admin_audit (user_id, user_name, action, target, detail) VALUES ($1,$2,$3,$4,$5)`, [userId, userName, action, target, detail]);
    },
    async listAudit({ userName = null, limit = 300 } = {}) {
      const { rows } = await pool.query(
        `SELECT id::int AS id, user_id::int AS user_id, user_name, action, target, detail, created_at FROM admin_audit
         WHERE ($1::text IS NULL OR user_name=$1) ORDER BY id DESC LIMIT $2`,
        [userName, limit],
      );
      return rows;
    },
    // ---------- Uploaded attachments ----------
    async addFile({ name, mime, kind, size, sha1, data, createdBy = null }) {
      const same = await one(`SELECT id::int AS id FROM bot_files WHERE sha1=$1 LIMIT 1`, [sha1]);
      if (same) return { id: same.id, existed: true };
      return one(
        `INSERT INTO bot_files (name, mime, kind, size, sha1, data, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id::int AS id`,
        [name, mime, kind, size, sha1, data, createdBy],
      );
    },
    async listFiles() {
      const { rows } = await pool.query(`SELECT id::int AS id, name, mime, kind, size, created_by, created_at FROM bot_files ORDER BY id DESC`);
      return rows;
    },
    async getFile(id) {
      return one(`SELECT id::int AS id, name, mime, kind, size, sha1, data FROM bot_files WHERE id=$1`, [id]);
    },
    async deleteFile(id) {
      return (await pool.query(`DELETE FROM bot_files WHERE id=$1`, [id])).rowCount === 1;
    },
  };
}
