// Central config. All secrets come from environment variables (set in Railway).
function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

// "+08:00" -> 480 (minutes east of UTC)
export function tzOffsetMinutes(v) {
  const tz = /^([+-])(\d{2}):(\d{2})$/.exec(v || '');
  return tz ? (tz[1] === '-' ? -1 : 1) * (Number(tz[2]) * 60 + Number(tz[3])) : 480;
}

export const config = {
  port: Number(process.env.PORT || 8080),
  baseUrl: (process.env.BASE_URL || '').replace(/\/$/, ''),
  databaseUrl: req('DATABASE_URL'),
  mcpSecret: req('MCP_SECRET'), // path secret for /mcp/<secret> and admin pages
  tokenEncKey: req('TOKEN_ENC_KEY'), // 64 hex chars (32 bytes) for AES-256-GCM
  fbAppId: process.env.FB_APP_ID || '',
  fbAppSecret: process.env.FB_APP_SECRET || '',
  fbLoginConfigId: process.env.FB_LOGIN_CONFIG_ID || '', // optional: Facebook Login for Business config
  graphVersion: process.env.GRAPH_VERSION || 'v24.0',
  // The Marketing API drops a version after about a year, sooner than the rest of Graph: v24.0 ended on 2026-10-06.
  adsGraphVersion: process.env.ADS_GRAPH_VERSION || 'v26.0',
  defaultTz: process.env.DEFAULT_TZ_OFFSET || '+08:00', // Ulaanbaatar
  mediaDir: process.env.MEDIA_DIR || '/data/media',
  schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS || 60_000),
  // Messenger AI assistant (src/bot). The bot stays off until ANTHROPIC_API_KEY and MESSENGER_VERIFY_TOKEN are set.
  bot: {
    anthropicKey: process.env.ANTHROPIC_API_KEY || '',
    verifyToken: process.env.MESSENGER_VERIFY_TOKEN || '',
    model: process.env.BOT_MODEL || 'claude-haiku-5-5',
    hardModel: process.env.BOT_MODEL_HARD || 'claude-sonnet-5-5',
    workerIntervalMs: Number(process.env.BOT_WORKER_INTERVAL_MS || 1000),
    commentPollMs: Number(process.env.BOT_COMMENT_POLL_SECONDS ?? 120) * 1000, // 0 turns comment polling off
    pauseHours: Number(process.env.BOT_PAUSE_HOURS || 24),
    autoPriceOffer: process.env.BOT_AUTO_PRICE_OFFER !== '0', // send the 11 price images on a new chat's first message
    maxUserMsgsPerDay: Number(process.env.BOT_MAX_USER_MSGS_PER_DAY || 40),
    maxAiCallsPerDay: Number(process.env.BOT_MAX_AI_CALLS_PER_DAY || 2000),
    dailyCostUsd: Number(process.env.BOT_DAILY_COST_USD ?? 5), // 0 turns the daily AI cost limit off
    tzOffsetMinutes: tzOffsetMinutes(process.env.DEFAULT_TZ_OFFSET || '+08:00'),
    telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
  },
  // Agency operations agents (sales, analyst, kb, morning report). AGENCY_OPS=0 turns their schedule off.
  agencyOps: {
    enabled: process.env.AGENCY_OPS !== '0',
    model: process.env.AGENCY_OPS_MODEL || process.env.BOT_MODEL || 'claude-haiku-5-5',
    // The analyst ignores posts before this day: until the Meta app went Live they were not shown to the public.
    countFrom: process.env.AGENCY_COUNT_FROM || '2027-01-01T00:00:00+08:00',
    intervalMs: Number(process.env.AGENCY_OPS_INTERVAL_MS || 10 * 60_000),
    // Idle agents look into their own results, one at a time (src/agency/study.js). AGENCY_STUDY=0 turns it off.
    study: process.env.AGENCY_STUDY !== '0',
    studyModel: process.env.AGENCY_STUDY_MODEL || process.env.BOT_MODEL_HARD || 'claude-sonnet-5-5',
    // The owner's chat with the agents, and what it may cost in a day together with the reels and posters made.
    chatModel: process.env.AGENCY_CHAT_MODEL || process.env.BOT_MODEL_HARD || 'claude-sonnet-5-5',
    chatDailyUsd: Number(process.env.AGENCY_CHAT_DAILY_USD || 1),
    // The Video Editor's own reel every three days (src/agency/tasks.js). AGENCY_REELS=0 turns it off.
    reels: process.env.AGENCY_REELS !== '0',
  },
};

export const FB_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
  'pages_read_user_content',
  'read_insights',
  'business_management',
  'pages_messaging', // Messenger bot: send replies
  'pages_manage_metadata', // Messenger bot: subscribe pages to the webhook
];
