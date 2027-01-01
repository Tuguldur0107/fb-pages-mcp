// Claude for the agency's own work: plain text (ops agents, studies), JSON (scripts and reviews) and a
// conversation with tools (the office chat).

// The models think before they answer, and max_tokens caps the thinking and the answer together. The callers
// size maxTokens for the answer alone, so the thinking gets room of its own.
export const THINKING_ROOM = 3000;
const MAX_ROUNDS = 5; // calls to the model for one chat message

/**
 * Input tokens at the price of fresh ones: writing the cache costs 1.25 times as much, reading it 0.05 times
 * (0.1 on Haiku, so a little is missing there). The daily limit and the cost charts multiply by one input price.
 */
export const inputTokens = (u = {}) => Math.round((u.input_tokens || 0) + 1.25 * (u.cache_creation_input_tokens || 0) + 0.05 * (u.cache_read_input_tokens || 0));

/** create: client.messages.create; saveUsage(purpose, model, { input_tokens, output_tokens }) records what each call cost. */
export function createTextLlm({ create, defaultModel, saveUsage }) {
  const effortOf = (model, effort) => (/-4-5(-|$)/.test(model) ? {} : { effort }); // the 4.5 models do not take it
  async function call(body, purpose) {
    const res = await create(body);
    await saveUsage(purpose, body.model, { input_tokens: inputTokens(res.usage), output_tokens: res.usage?.output_tokens || 0 });
    if (res.stop_reason === 'max_tokens') throw new Error('AI хариугаа дуусгаж амжаагүй (max_tokens)');
    if (res.stop_reason === 'refusal') throw new Error('AI хариулахаас татгалзсан');
    return res;
  }
  const textOf = (res) => res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();

  return {
    /** user: a string, or content blocks (pictures). */
    async text(system, user, maxTokens, { model = defaultModel, purpose = 'ops' } = {}) {
      const e = effortOf(model, 'medium');
      return textOf(await call({ model, max_tokens: maxTokens + THINKING_ROOM, ...(e.effort ? { output_config: e } : {}), system, messages: [{ role: 'user', content: user }] }, purpose)) || null;
    },

    /** An object of the given JSON schema. */
    async json(system, user, schema, maxTokens, { model = defaultModel, purpose = 'ops' } = {}) {
      const res = await call({ model, max_tokens: maxTokens + THINKING_ROOM, output_config: { ...effortOf(model, 'medium'), format: { type: 'json_schema', schema } }, system, messages: [{ role: 'user', content: user }] }, purpose);
      if (res.stop_reason !== 'end_turn') throw new Error(`AI хариу дутуу (${res.stop_reason})`);
      return JSON.parse(textOf(res));
    },

    /**
     * One answer in a conversation. messages: [{ role, content }], the last one from the user. run(name, input)
     * does what a tool asks and returns what the model is told. Returns the model's words.
     */
    async converse({ system, messages, tools, run, maxTokens = 1500, model = defaultModel, purpose = 'chat' }) {
      const convo = [...messages]; const said = [];
      const e = effortOf(model, 'low'); // a chat answer should not keep a person waiting
      for (let round = 1; round <= MAX_ROUNDS; round += 1) {
        const res = await call({ model, max_tokens: maxTokens + THINKING_ROOM, ...(e.effort ? { output_config: e } : {}), cache_control: { type: 'ephemeral' }, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], tools, messages: convo }, purpose);
        const text = textOf(res); if (text) said.push(text);
        const calls = res.content.filter((b) => b.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || !calls.length) return said.join('\n\n');
        convo.push({ role: 'assistant', content: res.content });
        const results = [];
        for (const c of calls) {
          try { results.push({ type: 'tool_result', tool_use_id: c.id, content: String(await run(c.name, c.input || {})) }); } catch (err) { results.push({ type: 'tool_result', tool_use_id: c.id, content: err.message, is_error: true }); }
        }
        convo.push({ role: 'user', content: results });
      }
      return said.join('\n\n');
    },
  };
}
