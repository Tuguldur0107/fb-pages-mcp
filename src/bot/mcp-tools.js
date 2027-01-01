// MCP tools to watch and steer the Messenger bot from Claude chat.
import { z } from 'zod';
import { botStore, botMessenger, botActions } from './index.js';
import { config } from '../config.js';


export function registerBotTools(server, { wrap, resolvePages }) {
  server.registerTool('list_conversations', {
    title: 'List Messenger bot conversations',
    description: 'Recent Messenger chats the bot has seen, newest first, with status (bot | human) and the last message.',
    inputSchema: {
      page: z.string().optional().describe('Page id or name to filter by'),
      status: z.enum(['bot', 'human']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ page, status, limit = 20 }) => {
    const pageId = page ? (await resolvePages([page]))[0].id : null;
    return { conversations: await botStore.listConversations({ pageId, status, limit }) };
  }));

  server.registerTool('get_conversation', {
    title: 'Read one Messenger conversation',
    description: 'Messages of one conversation (user, assistant, staff), oldest first.',
    inputSchema: { conversation_id: z.number().int(), limit: z.number().int().min(1).max(200).optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ conversation_id, limit = 50 }) => {
    const conversation = await botStore.getConversation(conversation_id);
    if (!conversation) throw new Error(`Conversation ${conversation_id} not found`);
    return { conversation, messages: await botStore.recentMessages(conversation_id, limit) };
  }));

  server.registerTool('bot_pause', {
    title: 'Pause the bot in one conversation',
    description: 'Stop the bot answering this chat (a person takes over) for the given hours (default 24).',
    inputSchema: { conversation_id: z.number().int(), hours: z.number().min(1).max(720).optional() },
  }, wrap(async ({ conversation_id, hours = config.bot.pauseHours }) => {
    const until = await botActions.pause(conversation_id, hours);
    return { conversation_id, status: 'human', paused_until: until.toISOString() };
  }));

  server.registerTool('bot_resume', {
    title: 'Resume the bot in one conversation',
    description: 'Let the bot answer this chat again.',
    inputSchema: { conversation_id: z.number().int() },
  }, wrap(async ({ conversation_id }) => {
    await botActions.resume(conversation_id);
    return { conversation_id, status: 'bot' };
  }));

  server.registerTool('list_leads', {
    title: 'List leads collected by the bot',
    description: 'Leads (name, phone, company, need) saved by the Messenger bot, newest first.',
    inputSchema: { brand: z.enum(['chipmo', 'entry']).optional(), limit: z.number().int().min(1).max(200).optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ brand, limit = 50 }) => ({ leads: await botStore.listLeads({ brand, limit }) })));

  server.registerTool('update_lead', {
    title: 'Correct a lead\'s details',
    description: 'Changes the name, phone, company or need of one lead; fields left out stay as they are. The lead\'s status, deal value and note are not touched, and nothing is sent to the customer.',
    inputSchema: {
      lead_id: z.number().int(),
      name: z.string().trim().min(1).max(200).optional(),
      phone: z.string().trim().min(1).max(40).optional(),
      company: z.string().trim().min(1).max(200).optional(),
      need: z.string().trim().min(1).max(500).optional(),
    },
  }, wrap(async ({ lead_id, ...fields }) => {
    if (!Object.values(fields).some(Boolean)) throw new Error('Give at least one field to change');
    const lead = await botStore.correctLead(lead_id, fields);
    if (!lead) throw new Error(`Lead ${lead_id} not found`);
    return { updated: true, lead };
  }));

  server.registerTool('bot_reply_manual', {
    title: 'Send a manual reply in a Messenger conversation',
    description: 'Sends this exact text to the customer as the Page, and pauses the bot in that chat for 24 hours. Only within 24 hours of the customer\'s last message (Messenger policy).',
    inputSchema: { conversation_id: z.number().int(), text: z.string().min(1).max(2000) },
  }, wrap(async ({ conversation_id, text }) => {
    const until = await botActions.replyManual(conversation_id, text);
    return { sent: true, conversation_id, bot_paused_until: until.toISOString() };
  }));

  server.registerTool('bot_delete_user_data', {
    title: 'Delete one customer\'s data (privacy request)',
    description: 'Permanently deletes the conversation, its messages and the customer\'s leads. Use when a customer asks to delete their data. Cannot be undone; confirm with the user first.',
    inputSchema: { conversation_id: z.number().int() },
    annotations: { destructiveHint: true },
  }, wrap(async ({ conversation_id }) => {
    const r = await botStore.deleteUserData(conversation_id);
    if (!r) throw new Error(`Conversation ${conversation_id} not found`);
    return { deleted: true, conversation_id, ...r };
  }));

  server.registerTool('bot_page_diagnostics', {
    title: 'Check a Page\'s Messenger setup',
    description: 'Lists every app subscribed to the Page\'s webhooks (another bot here can take messages away from ours) and the Page\'s Messenger profile: ice breakers (suggested first questions), greeting and Get Started button.',
    inputSchema: { pages: z.array(z.string()).min(1).describe('Page ids or names, or ["all"]') },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ pages }) => {
    const out = [];
    for (const p of await resolvePages(pages)) out.push({ page: p.name, page_id: p.id, ...(await botMessenger.diagnose(p.id)) });
    return { results: out };
  }));

  server.registerTool('bot_set_ice_breakers', {
    title: 'Set the suggested first questions in Messenger',
    description: 'Replaces the ice breakers (up to 4 questions shown to people who open a new chat with the Page). Pass an empty list to remove them. Visible to customers; confirm the wording with the user first.',
    inputSchema: {
      page: z.string().describe('Page id or name'),
      questions: z.array(z.string().min(1).max(80)).max(4),
    },
  }, wrap(async ({ page, questions }) => {
    const [p] = await resolvePages([page]);
    await botMessenger.setIceBreakers(p.id, questions);
    return { page: p.name, ice_breakers: questions, ...(await botMessenger.diagnose(p.id)) };
  }));

  server.registerTool('bot_thread_owners', {
    title: 'Who controls the latest Messenger threads',
    description: 'Lists the latest Messenger threads of a Page (customer name, psid, last update) and which app controls each one. A thread controlled by another app never reaches the bot.',
    inputSchema: { page: z.string().describe('Page id or name'), limit: z.number().int().min(1).max(25).optional() },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ page, limit = 5 }) => {
    const [p] = await resolvePages([page]);
    const threads = await botMessenger.recentThreads(p.id, limit);
    const me = String(config.fbAppId || process.env.FB_APP_ID || '');
    return { page: p.name, this_app_id: me, threads: threads.map((t) => ({ ...t, controlled_by_this_app: t.owner_app_id === me })) };
  }));

  server.registerTool('bot_take_thread_control', {
    title: 'Give one Messenger thread to the bot',
    description: 'Takes control of one thread (by psid from bot_thread_owners) away from another app, so the bot receives its messages. The app must be allowed to take control in the Page conversation routing settings.',
    inputSchema: { page: z.string().describe('Page id or name'), psid: z.string().describe('Customer psid from bot_thread_owners') },
  }, wrap(async ({ page, psid }) => {
    const [p] = await resolvePages([page]);
    const res = await botMessenger.takeThreadControl(p.id, psid);
    return { page: p.name, psid, ...res };
  }));

  server.registerTool('bot_subscribe_page', {
    title: 'Subscribe Pages to the Messenger webhook',
    description: 'Subscribes the app to messages, messaging_postbacks and message_echoes on the given Pages so the bot receives chats. Needs pages_messaging and pages_manage_metadata (log in again via /auth/login after adding them).',
    inputSchema: { pages: z.array(z.string()).min(1).describe('Page ids or names, or ["all"]') },
  }, wrap(async ({ pages }) => {
    const out = [];
    for (const p of await resolvePages(pages)) {
      try { out.push({ page: p.name, page_id: p.id, ok: true, ...(await botMessenger.subscribePage(p.id)) }); }
      catch (e) { out.push({ page: p.name, page_id: p.id, ok: false, error: e.message }); }
    }
    return { results: out };
  }));
}
