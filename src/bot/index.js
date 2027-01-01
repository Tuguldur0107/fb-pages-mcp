// Wires the Messenger AI assistant into the express app and starts its worker.
import path from 'node:path';
import express from 'express';
import { config } from '../config.js';
import { pool, getPageToken, listPages } from '../db.js';
import { createPgStore } from './store.js';
import { createWebhookRouter } from './webhook.js';
import { startBotWorker } from './worker.js';
import { handleEvent } from './handler.js';
import { createLlm } from './llm.js';
import { createMessenger } from './messenger.js';
import { createNotifier } from './notify.js';
import { brandForPage } from './brands.js';
import { checkPages } from './pagecheck.js';
import { systemPromptFor } from './prompt.js';
import { createBotActions } from './actions.js';
import { createSettings } from './settings.js';
import { startCommentPoller } from './commentpoll.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
export const ASSETS_DIR = path.join(ROOT, 'assets');

export const botStore = createPgStore(pool);
export const botNotify = createNotifier({ token: config.bot.telegramToken, chatId: config.bot.telegramChatId });
export const botMessenger = createMessenger({ graphVersion: config.graphVersion, getPageToken, store: botStore });
export const botSettings = createSettings({ store: botStore });
export const botActions = createBotActions({ store: botStore, messenger: botMessenger, pauseHours: config.bot.pauseHours });

export function botEnabled() {
  return !!(config.bot.anthropicKey && config.bot.verifyToken && config.fbAppSecret);
}

export function mountBot(app) {
  // Public price-offer images (also usable as image URLs in page posts).
  app.use('/media/bizpro', express.static(path.join(ASSETS_DIR, 'bizpro'), { maxAge: '1d', index: false }));

  if (!botEnabled()) {
    console.log('[bot] Messenger bot is off: set ANTHROPIC_API_KEY, MESSENGER_VERIFY_TOKEN and FB_APP_SECRET to turn it on.');
    return;
  }
  const llm = createLlm({ apiKey: config.bot.anthropicKey, model: config.bot.model, hardModel: config.bot.hardModel });
  const deps = {
    store: botStore, llm, messenger: botMessenger, notify: botNotify, brandForPage, systemPromptFor, settings: botSettings,
    appId: config.fbAppId, assetsDir: ASSETS_DIR, pauseHours: config.bot.pauseHours, autoPriceOffer: config.bot.autoPriceOffer,
    maxUserMsgsPerDay: config.bot.maxUserMsgsPerDay, maxAiCallsPerDay: config.bot.maxAiCallsPerDay, dailyCostUsd: config.bot.dailyCostUsd, tzOffsetMinutes: config.bot.tzOffsetMinutes, historyTurns: 20, adminUrl: config.baseUrl,
  };
  const worker = startBotWorker({ pool, process: (ev) => handleEvent(ev, deps), intervalMs: config.bot.workerIntervalMs, notify: botNotify });
  app.use(createWebhookRouter({
    verifyToken: config.bot.verifyToken,
    appSecret: config.fbAppSecret,
    enqueue: (pageId, ev) => botStore.enqueue(pageId, ev),
    kick: worker.kick,
  }));
  if (config.bot.commentPollMs > 0) {
    startCommentPoller({
      listPages, brandForPage, messenger: botMessenger, settings: botSettings,
      enqueue: (pageId, ev) => botStore.enqueue(pageId, ev), kick: worker.kick, intervalMs: config.bot.commentPollMs,
    });
  }
  console.log(`[bot] Messenger bot on (model ${config.bot.model}, hard ${config.bot.hardModel}${config.bot.commentPollMs > 0 ? `, comments checked every ${config.bot.commentPollMs / 1000}s` : ''})`);
  checkPages({ messenger: botMessenger }).catch((e) => console.error('[bot] page check failed:', e.message));
}
