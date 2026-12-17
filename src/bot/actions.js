// Actions shared by the MCP tools and the admin dashboard.
const HOUR = 3600_000;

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
      if (!last || Date.now() - new Date(last).getTime() > 24 * HOUR) {
        throw new Error('The customer last wrote more than 24 hours ago; Messenger policy does not allow a normal reply now.');
      }
      await messenger.sendText(c.page_id, c.psid, text);
      await store.addMessage(convId, 'staff', text, { author });
      const until = new Date(Date.now() + pauseHours * HOUR);
      await store.setStatus(convId, 'human', until);
      return until;
    },
  };
}
