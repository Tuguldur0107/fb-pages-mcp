// Actions shared by the MCP tools and the admin dashboard.
const HOUR = 3600_000;
export const REPLY_WINDOW_MS = 24 * HOUR;

/** Milliseconds left to answer a customer (Messenger allows 24h after their last message); 0 when closed. */
export const replyWindowLeft = (last, now = Date.now()) => (last ? Math.max(0, new Date(last).getTime() + REPLY_WINDOW_MS - now) : 0);

export function createBotActions({ store, messenger, pauseHours }) {
  return {
    async pause(convId, hours = pauseHours) {
      const until = new Date(Date.now() + hours * HOUR);
      await store.setStatus(convId, 'human', until);
      return until;
    },
    async resume(convId) {
      await store.setStatus(convId, 'bot', null);
    },
    /** Sends staff text as the Page and pauses the bot. Messenger allows it only within 24h of the customer's last message. */
    async replyManual(convId, text, { author = null } = {}) {
      const c = await store.getConversation(convId);
      if (!c) throw new Error(`Conversation ${convId} not found`);
      const last = await store.lastUserMessageAt(convId);
      if (!replyWindowLeft(last)) {
        throw new Error('Харилцагч сүүлийн 24 цагт бичээгүй тул Messenger одоо хариу илгээхийг зөвшөөрөхгүй. Дахин бичсэний дараа хариулна уу.');
      }
      await messenger.sendText(c.page_id, c.psid, text);
      await store.addMessage(convId, 'staff', text, { author });
      const until = new Date(Date.now() + pauseHours * HOUR);
      await store.setStatus(convId, 'human', until);
      return until;
    },
  };
}
