import pg from 'pg';
import { config } from './config.js';
import { encrypt, decrypt } from './crypto.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });

export async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pages (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      category    TEXT,
      token_enc   TEXT NOT NULL,
      active      BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id          BIGSERIAL PRIMARY KEY,
      kind        TEXT NOT NULL,          -- story | post | reel
      page_id     TEXT NOT NULL REFERENCES pages(id),
      payload     JSONB NOT NULL,
      run_at      TIMESTAMPTZ NOT NULL,
      status      TEXT NOT NULL DEFAULT 'pending', -- pending|running|done|failed|cancelled
      attempts    INT NOT NULL DEFAULT 0,
      result      JSONB,
      error       TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs (status, run_at);

    -- Messenger AI assistant (src/bot)
    CREATE UNIQUE INDEX IF NOT EXISTS jobs_bot_mid_uq ON jobs ((payload->>'mid')) WHERE kind = 'bot_reply';
    CREATE TABLE IF NOT EXISTS bot_conversations (
      id            BIGSERIAL PRIMARY KEY,
      page_id       TEXT NOT NULL,
      psid          TEXT NOT NULL,
      brand         TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'bot',   -- bot | human
      paused_until  TIMESTAMPTZ,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (page_id, psid)
    );
    CREATE TABLE IF NOT EXISTS bot_messages (
      id               BIGSERIAL PRIMARY KEY,
      conversation_id  BIGINT NOT NULL REFERENCES bot_conversations(id),
      role             TEXT NOT NULL,              -- user | assistant | staff | system
      text             TEXT NOT NULL,
      mid              TEXT UNIQUE,
      model            TEXT,
      input_tokens     INT,
      output_tokens    INT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS bot_messages_conv_idx ON bot_messages (conversation_id, id);
    CREATE TABLE IF NOT EXISTS bot_leads (
      id          BIGSERIAL PRIMARY KEY,
      page_id     TEXT NOT NULL,
      psid        TEXT NOT NULL,
      brand       TEXT NOT NULL,
      name        TEXT,
      phone       TEXT,
      company     TEXT,
      need        TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- Files uploaded in /admin to send with automatic replies (kept here so they survive redeploys)
    CREATE TABLE IF NOT EXISTS bot_files (
      id          BIGSERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      mime        TEXT NOT NULL,
      kind        TEXT NOT NULL,                  -- image | file
      size        INT NOT NULL,
      sha1        TEXT NOT NULL,
      data        BYTEA NOT NULL,
      created_by  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- Dashboard staff accounts and what they did
    CREATE TABLE IF NOT EXISTS admin_users (
      id             BIGSERIAL PRIMARY KEY,
      username       TEXT NOT NULL UNIQUE,
      name           TEXT NOT NULL,
      password_hash  TEXT NOT NULL,                -- scrypt:salt:hash
      role           TEXT NOT NULL DEFAULT 'staff', -- owner | staff
      active         BOOLEAN NOT NULL DEFAULT TRUE,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_login_at  TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS admin_audit (
      id          BIGSERIAL PRIMARY KEY,
      user_id     BIGINT,                         -- 0 = owner login with MCP_SECRET
      user_name   TEXT NOT NULL,
      action      TEXT NOT NULL,
      target      TEXT,
      detail      TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS admin_audit_time_idx ON admin_audit (created_at DESC);
    ALTER TABLE bot_messages ADD COLUMN IF NOT EXISTS author TEXT;
    -- Facebook login for staff: a first login is a request that waits for the owner's approval.
    ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS fb_id TEXT;
    ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS pending BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE admin_users ALTER COLUMN password_hash DROP NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS admin_users_fb_idx ON admin_users (fb_id) WHERE fb_id IS NOT NULL;
    -- Sales pipeline on leads
    ALTER TABLE bot_leads ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new';  -- new | contacted | quoted | won | lost
    ALTER TABLE bot_leads ADD COLUMN IF NOT EXISTS value_mnt BIGINT;
    ALTER TABLE bot_leads ADD COLUMN IF NOT EXISTS note TEXT;
    ALTER TABLE bot_leads ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
    -- Things the bot could not handle (handoffs, unknown questions, caps), for the dashboard.
    CREATE TABLE IF NOT EXISTS bot_events (
      id               BIGSERIAL PRIMARY KEY,
      conversation_id  BIGINT,
      kind             TEXT NOT NULL,              -- handoff | unknown | cap
      question         TEXT,
      detail           TEXT,
      resolved_at      TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS bot_events_kind_idx ON bot_events (kind, created_at);
    CREATE TABLE IF NOT EXISTS bot_settings (
      key         TEXT PRIMARY KEY,
      value       JSONB NOT NULL,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- One private Messenger reply per comment, and per person per post.
    CREATE TABLE IF NOT EXISTS bot_comment_replies (
      comment_id  TEXT PRIMARY KEY,
      page_id     TEXT NOT NULL,
      post_id     TEXT,
      from_id     TEXT,
      psid        TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS bot_comment_replies_person_idx ON bot_comment_replies (page_id, post_id, from_id);
    CREATE INDEX IF NOT EXISTS bot_comment_replies_recent_idx ON bot_comment_replies (page_id, from_id, created_at);
    -- Content studio: posts the agent team prepared, waiting for the owner's approval in /admin/approvals.
    CREATE TABLE IF NOT EXISTS content_drafts (
      id           BIGSERIAL PRIMARY KEY,
      page_id      TEXT NOT NULL,
      brand        TEXT,
      caption      TEXT NOT NULL,
      image_urls   JSONB NOT NULL DEFAULT '[]',
      schedule_at  TIMESTAMPTZ,
      idea         TEXT,
      critic       JSONB,
      created_by   TEXT,
      status       TEXT NOT NULL DEFAULT 'pending', -- pending | publishing | published | rejected | failed
      decided_by   TEXT,
      decided_at   TIMESTAMPTZ,
      note         TEXT,
      result       JSONB,
      error        TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS content_drafts_status_idx ON content_drafts (status, created_at);
    ALTER TABLE content_drafts ADD COLUMN IF NOT EXISTS video_url TEXT;   -- set for a reel draft
    -- Agency office board: each agent's latest status, and a log of status changes.
    CREATE TABLE IF NOT EXISTS agency_agents (
      agent       TEXT PRIMARY KEY,
      status      TEXT NOT NULL DEFAULT 'idle',    -- working | done | waiting | idle
      task        TEXT,
      note        TEXT,
      progress    INT,
      draft_id    BIGINT,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS agency_log (
      id          BIGSERIAL PRIMARY KEY,
      agent       TEXT NOT NULL,
      status      TEXT NOT NULL,
      task        TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE agency_log ADD COLUMN IF NOT EXISTS note TEXT;
    ALTER TABLE agency_log ADD COLUMN IF NOT EXISTS draft_id BIGINT;
    CREATE INDEX IF NOT EXISTS agency_log_agent_idx ON agency_log (agent, id DESC);
    -- Operations agents (src/agency/ops.js): proposals for a person to act on, and their periodic reports.
    CREATE TABLE IF NOT EXISTS agency_suggestions (
      id          BIGSERIAL PRIMARY KEY,
      agent       TEXT NOT NULL,                   -- sales | kb | analyst | manager
      kind        TEXT NOT NULL,                   -- follow_up | kb_edit | ...
      ref         TEXT,                            -- what it is about, e.g. lead:12
      title       TEXT NOT NULL,
      body        TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'pending', -- pending | done | dismissed
      decided_by  TEXT,
      decided_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS agency_suggestions_status_idx ON agency_suggestions (status, agent, id DESC);
    CREATE TABLE IF NOT EXISTS agency_reports (
      id            BIGSERIAL PRIMARY KEY,
      agent         TEXT NOT NULL,
      period_start  TIMESTAMPTZ,
      period_end    TIMESTAMPTZ,
      data          JSONB,
      text          TEXT NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- What agents tell each other (src/agency/talk.js), and what they look into when idle (src/agency/study.js).
    CREATE TABLE IF NOT EXISTS agency_messages (
      id          BIGSERIAL PRIMARY KEY,
      from_agent  TEXT NOT NULL,
      to_agent    TEXT NOT NULL,
      text        TEXT NOT NULL,
      draft_id    BIGINT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS agency_messages_created_idx ON agency_messages (created_at);
    CREATE TABLE IF NOT EXISTS agency_studies (
      id           BIGSERIAL PRIMARY KEY,
      agent        TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'working', -- working | done | thin (too few records) | failed
      topic        TEXT,
      finding      TEXT,
      to_agent     TEXT,
      model        TEXT,
      error        TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at  TIMESTAMPTZ
    );
    -- AI calls of the agency agents. Counted with the Messenger bot's in the daily limit and the cost charts.
    CREATE TABLE IF NOT EXISTS agency_ai_usage (
      id             BIGSERIAL PRIMARY KEY,
      purpose        TEXT NOT NULL,
      model          TEXT NOT NULL,
      input_tokens   INT NOT NULL DEFAULT 0,
      output_tokens  INT NOT NULL DEFAULT 0,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS agency_ai_usage_created_idx ON agency_ai_usage (created_at);
    -- The owner's conversations with the agents (src/agency/chat.js), and the work given to them (src/agency/tasks.js).
    CREATE TABLE IF NOT EXISTS agency_chats (
      id          BIGSERIAL PRIMARY KEY,
      agent       TEXT NOT NULL,
      role        TEXT NOT NULL,                   -- owner | agent
      text        TEXT NOT NULL,
      draft_id    BIGINT,
      seen_at     TIMESTAMPTZ,                     -- when the owner saw an agent's message
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS agency_chats_agent_idx ON agency_chats (agent, id DESC);
    CREATE TABLE IF NOT EXISTS agency_tasks (
      id           BIGSERIAL PRIMARY KEY,
      agent        TEXT NOT NULL,                  -- who does it
      kind         TEXT NOT NULL,                  -- reel | poster | report | note
      brand        TEXT,
      text         TEXT NOT NULL,
      schedule_at  TIMESTAMPTZ,                    -- suggested time of the post
      asked_in     TEXT,                           -- the agent whose chat it came from; null: the schedule
      status       TEXT NOT NULL DEFAULT 'open',   -- open | working | done | failed | cancelled
      result       TEXT,
      draft_id     BIGINT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at   TIMESTAMPTZ,
      finished_at  TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS agency_tasks_status_idx ON agency_tasks (status, id);
    -- Paid boosts of Page posts (src/agency/boosts.js). An agent adds a proposal; only the owner's press starts one.
    CREATE TABLE IF NOT EXISTS agency_boosts (
      id            BIGSERIAL PRIMARY KEY,
      page_id       TEXT NOT NULL,
      page_name     TEXT NOT NULL,
      post_id       TEXT NOT NULL,
      promote_id    TEXT NOT NULL,                  -- the id Meta promotes the post by
      post_text     TEXT NOT NULL DEFAULT '',       -- the post as it was proposed; a changed post is not boosted
      post_url      TEXT,
      post_image    TEXT,
      goal          TEXT NOT NULL,
      reason        TEXT,
      proposed_by   TEXT NOT NULL,                  -- agent
      budget_cents  INT NOT NULL CHECK (budget_cents > 0), -- for the whole boost, the most it can cost
      days          INT NOT NULL CHECK (days > 0),
      country       TEXT NOT NULL DEFAULT 'MN',
      age_min       INT NOT NULL DEFAULT 18,
      age_max       INT NOT NULL DEFAULT 65,
      rev           INT NOT NULL DEFAULT 1,         -- goes up with every change; an approval names the one it saw
      status        TEXT NOT NULL DEFAULT 'pending', -- pending | starting | running | unknown | stopped | finished | declined | failed
      decided_by    TEXT,
      decided_at    TIMESTAMPTZ,
      end_at        TIMESTAMPTZ,
      stopped_at    TIMESTAMPTZ,
      ad_account    TEXT,
      campaign_id   TEXT,
      adset_id      TEXT,
      ad_id         TEXT,
      spend_cents   INT,
      reach         INT,
      chats         INT,
      delivery      TEXT,
      synced_at     TIMESTAMPTZ,
      error         TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- One open proposal or boost per post, whatever is pressed and however often.
    CREATE UNIQUE INDEX IF NOT EXISTS agency_boosts_open_uq ON agency_boosts (post_id) WHERE status IN ('pending','starting','running','unknown');
    CREATE TABLE IF NOT EXISTS bot_assets (
      key            TEXT PRIMARY KEY,             -- page_id:file:sha1 -> reusable Messenger attachment_id
      attachment_id  TEXT NOT NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}

export async function upsertPage({ id, name, category, token }) {
  await pool.query(
    `INSERT INTO pages (id, name, category, token_enc, active, updated_at)
     VALUES ($1,$2,$3,$4,TRUE,now())
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, category=EXCLUDED.category,
       token_enc=EXCLUDED.token_enc, active=TRUE, updated_at=now()`,
    [id, name, category || null, encrypt(token)],
  );
}

export async function listPages() {
  const { rows } = await pool.query(
    'SELECT id, name, category, updated_at FROM pages WHERE active ORDER BY name',
  );
  return rows;
}

export async function getPageToken(pageId) {
  const { rows } = await pool.query('SELECT token_enc FROM pages WHERE id=$1 AND active', [pageId]);
  if (!rows[0]) throw new Error(`Page ${pageId} is not connected. Run list_pages to see connected pages.`);
  return decrypt(rows[0].token_enc);
}

// Resolve page references given as ids or (partial, case-insensitive) names.
export async function resolvePages(refs) {
  const pages = await listPages();
  if (!refs || refs.length === 0) throw new Error('Give at least one page (id or name).');
  if (refs.length === 1 && String(refs[0]).toLowerCase() === 'all') return pages;
  return refs.map((ref) => {
    const r = String(ref).trim().toLowerCase();
    const exact = pages.find((p) => p.id === ref || p.name.toLowerCase() === r);
    if (exact) return exact;
    const partial = pages.filter((p) => p.name.toLowerCase().includes(r));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new Error(`"${ref}" matches several pages: ${partial.map((p) => p.name).join(', ')}`);
    }
    throw new Error(`No connected page matches "${ref}".`);
  });
}

export async function createJob({ kind, pageId, payload, runAt }) {
  const { rows } = await pool.query(
    'INSERT INTO jobs (kind, page_id, payload, run_at) VALUES ($1,$2,$3,$4) RETURNING id',
    [kind, pageId, payload, runAt],
  );
  return Number(rows[0].id);
}
