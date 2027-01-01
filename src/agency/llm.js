// Plain text from Claude for the agency's own work (ops agents and studies).

// The models think before they answer, and max_tokens caps the thinking and the answer together. The callers
// size maxTokens for the answer alone, so the thinking gets room of its own.
export const THINKING_ROOM = 3000;

/** create: client.messages.create; saveUsage(purpose, model, usage) records what each call cost. */
export function createTextLlm({ create, defaultModel, saveUsage }) {
  return {
    async text(system, user, maxTokens, { model = defaultModel, purpose = 'ops' } = {}) {
      const effort = /-4-5(-|$)/.test(model) ? {} : { output_config: { effort: 'medium' } }; // the 4.5 models do not take it
      const res = await create({ model, max_tokens: maxTokens + THINKING_ROOM, ...effort, system, messages: [{ role: 'user', content: user }] });
      await saveUsage(purpose, model, res.usage || {});
      if (res.stop_reason === 'max_tokens') throw new Error('AI хариугаа дуусгаж амжаагүй (max_tokens)');
      if (res.stop_reason === 'refusal') throw new Error('AI хариулахаас татгалзсан');
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim() || null;
    },
  };
}
