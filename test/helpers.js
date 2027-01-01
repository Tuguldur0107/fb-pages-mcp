// In-memory store with the same shape as src/bot/store.js, plus fakes for the outside world.
export function memoryStore() {
  const s = { convs: [], msgs: [], leads: [], assets: new Map(), jobs: [], events: [], settings: new Map(), comments: [], files: [] };
  return {
    s,
    async enqueue(pageId, p) { if (s.jobs.some((j) => j.mid === p.mid)) return false; s.jobs.push({ pageId, ...p }); return true; },
    async conversation(pageId, psid, brand) {
      let c = s.convs.find((x) => x.page_id === pageId && x.psid === psid);
      if (!c) { c = { id: s.convs.length + 1, page_id: pageId, psid, brand, status: 'bot', paused_until: null }; s.convs.push(c); }
      return { ...c };
    },
    async getConversation(id) { return s.convs.find((c) => c.id === id) || null; },
    async addMessage(convId, role, text, { mid = null, model = null, inputTokens = null, outputTokens = null } = {}) {
      if (mid && s.msgs.some((m) => m.mid === mid)) return false;
      s.msgs.push({ conversation_id: convId, role, text, mid, model, input_tokens: inputTokens, output_tokens: outputTokens, created_at: new Date() });
      return true;
    },
    async recentMessages(convId, n) { return s.msgs.filter((m) => m.conversation_id === convId).slice(-n); },
    async setStatus(convId, status, until) { const c = s.convs.find((x) => x.id === convId); c.status = status; c.paused_until = until; },
    async countUserMessagesSince(convId, since) { return s.msgs.filter((m) => m.conversation_id === convId && m.role === 'user' && m.created_at > since).length; },
    async countAiCallsSince(since) { return s.msgs.filter((m) => m.model && m.created_at > since).length; },
    async hasMessageSince(convId, role, text, since) { return s.msgs.some((m) => m.conversation_id === convId && m.role === role && m.text === text && m.created_at > since); },
    async lastUserMessageAt(convId) { const u = s.msgs.filter((m) => m.conversation_id === convId && m.role === 'user'); return u.length ? u[u.length - 1].created_at : null; },
    async saveLead(l) { s.leads.push(l); },
    async openLead(pageId, psid) {
      const i = s.leads.findLastIndex((l) => l.pageId === pageId && l.psid === psid && !['won', 'lost'].includes(l.status));
      return i < 0 ? null : { id: i, ...s.leads[i] };
    },
    async extendLead(id, v) { for (const k of ['name', 'phone', 'company', 'need']) if (v[k]) s.leads[id][k] = v[k]; },
    async usageByModel(since) {
      const by = new Map();
      for (const m of s.msgs.filter((x) => x.model && x.created_at > since)) {
        const u = by.get(m.model) || { model: m.model, calls: 0, input_tokens: 0, output_tokens: 0 };
        u.calls++; u.input_tokens += m.input_tokens || 0; u.output_tokens += m.output_tokens || 0; by.set(m.model, u);
      }
      return [...by.values()];
    },
    async addEvent(convId, kind, { question = null, detail = null } = {}) { s.events.push({ id: s.events.length + 1, conversation_id: convId, kind, question, detail, created_at: new Date() }); },
    async getSetting(k) { return s.settings.get(k) ?? null; },
    async setSetting(k, v) { s.settings.set(k, v); },
    async commentReplied({ commentId, pageId, postId, fromId, since = null }) { return s.comments.some((c) => c.commentId === commentId || (c.pageId === pageId && c.fromId === fromId && (c.postId === postId || (since && c.at > since)))); },
    async saveCommentReply(c) { s.comments.push({ ...c, at: c.at || new Date() }); return true; },
    async hasEventSince(kind, since) { return s.events.some((e) => e.kind === kind && e.created_at > since); },
    async getFile(id) { return s.files.find((f) => f.id === id) || null; },
    async assetGet(k) { return s.assets.get(k) || null; },
    async assetSet(k, v) { s.assets.set(k, v); },
  };
}

export function fakeMessenger() {
  const sent = [];
  return {
    sent,
    async typing() {},
    async sendText(pageId, psid, text) { sent.push({ type: 'text', psid, text }); },
    async sendImageFile(pageId, psid, file) { sent.push({ type: 'image', psid, file }); },
    async sendBytes(pageId, psid, f) { sent.push({ type: f.kind === 'image' ? 'image' : 'file', psid, name: f.name }); },
    async privateReply(pageId, commentId, text, button) { sent.push({ type: 'private', commentId, text, button }); return { recipient_id: `PS-${commentId}` }; },
  };
}

export function fakeNotify() {
  const notes = [];
  return { notes, async send(t) { notes.push(t); return true; } };
}

// llm that returns a scripted answer per call
export function scriptedLlm(answers) {
  const calls = [];
  return {
    calls,
    async respond(input) {
      calls.push(input);
      const a = answers[Math.min(calls.length - 1, answers.length - 1)];
      return { text: a.text ?? '', actions: a.actions ?? [], model: 'test-model', usage: { input: 10, output: 5 } };
    },
  };
}
