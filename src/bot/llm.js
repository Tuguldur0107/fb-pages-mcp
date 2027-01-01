// Claude call with tools. Returns { text, actions[], model, usage }.
// Tool effects are not executed here: the handler applies them, so this stays easy to test and to eval.
import Anthropic from '@anthropic-ai/sdk';
import { IMAGE_TOPICS, MAX_TOPIC_IMAGES } from './topics.js';

export const TOOLS = {
  save_lead: {
    name: 'save_lead',
    description: 'Save a sales lead when the customer gives contact details or wants a quote, demo, contract or call back. Call once you have at least a phone number or a name, and only when the latest message makes a request or gives contact details: never for a greeting, never to repeat a lead already saved.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Customer name' },
        phone: { type: 'string', description: 'Phone number' },
        company: { type: 'string', description: 'Company / organization name' },
        need: { type: 'string', description: 'What they want, one short line in Mongolian' },
      },
      required: ['need'],
    },
  },
  handoff_to_human: {
    name: 'handoff_to_human',
    description: 'Hand the conversation to a staff member. The bot then stays silent in this chat for 24 hours. Use for complaints, angry customers, requests to talk to a person, and questions you cannot answer from the knowledge.',
    input_schema: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'One short line in Mongolian for staff' } },
      required: ['reason'],
    },
  },
  note_unknown_question: {
    name: 'note_unknown_question',
    description: 'Record a customer question that the knowledge does not answer, so staff can add the answer to the knowledge. Call it whenever you could not answer from the knowledge, together with your reply.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The customer question, short, in Mongolian' },
        missing: { type: 'string', description: 'What information was missing, one short line in Mongolian' },
      },
      required: ['question'],
    },
  },
  send_price_offer: {
    name: 'send_price_offer',
    description: 'Send all 11 price-offer images (packages, software, tags, devices) after your text reply. For general price questions and the full offer; for one package, product or topic use send_images.',
    input_schema: { type: 'object', properties: {} },
  },
  send_images: {
    name: 'send_images',
    description: `Send the image for a specific topic after your text reply, whenever the customer asks about that package, product, service, partner system or about our customers. Allowed even if the full price offer was sent before. Topics: ${Object.entries(IMAGE_TOPICS).map(([k, v]) => `${k} (${v.label})`).join(', ')}.`,
    input_schema: {
      type: 'object',
      properties: {
        topics: { type: 'array', items: { type: 'string', enum: Object.keys(IMAGE_TOPICS) }, minItems: 1, maxItems: MAX_TOPIC_IMAGES },
      },
      required: ['topics'],
    },
  },
  think_harder: {
    name: 'think_harder',
    description: 'Hand this turn to a stronger model when the question needs careful multi-step reasoning you are not confident about.',
    input_schema: { type: 'object', properties: { why: { type: 'string' } } },
  },
};

export function toolsFor(brand, { allowThinkHarder }) {
  const list = [TOOLS.save_lead, TOOLS.handoff_to_human, TOOLS.note_unknown_question];
  if (brand.priceOffer) list.push(TOOLS.send_price_offer, TOOLS.send_images);
  if (allowThinkHarder) list.push(TOOLS.think_harder);
  return list;
}

// history: [{ role: 'user'|'assistant', text }] oldest first. Same-role turns are merged.
export function toApiMessages(history) {
  const merged = [];
  for (const m of history) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += `\n${m.text}`;
    else merged.push({ role: m.role, content: m.text });
  }
  while (merged.length && merged[0].role !== 'user') merged.shift();
  return merged;
}

// The models think before they answer and max_tokens caps both, so it leaves room for the thinking. It is a
// ceiling, not a target: replies stay as short as the prompt asks.
export const MAX_TOKENS = 6000;

const REFUSAL_TEXT = 'Таны асуултад манай ажилтан удахгүй хариулна. Баярлалаа!';

export function createLlm({ apiKey, model, hardModel, client }) {
  const anthropic = client || new Anthropic({ apiKey });

  async function runOnce(useModel, system, brand, messages, allowThinkHarder) {
    const actions = [];
    const usage = { input: 0, output: 0, cacheRead: 0 };
    const convo = [...messages];
    let lastText = '';
    for (let step = 0; step < 4; step++) {
      const res = await anthropic.messages.create({
        model: useModel,
        max_tokens: MAX_TOKENS,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: toolsFor(brand, { allowThinkHarder }),
        messages: convo,
      });
      usage.input += res.usage?.input_tokens || 0;
      usage.output += res.usage?.output_tokens || 0;
      usage.cacheRead += res.usage?.cache_read_input_tokens || 0;
      if (res.stop_reason === 'refusal') {
        return { text: REFUSAL_TEXT, actions: [...actions, { name: 'handoff_to_human', input: { reason: 'AI хариулахаас татгалзсан' } }], usage };
      }
      // Cut off in the middle: half an answer, or a half-written lead, never goes out. A person takes over.
      if (res.stop_reason === 'max_tokens') {
        console.error(`[bot] ${useModel}: answer cut at ${MAX_TOKENS} tokens`);
        return { text: REFUSAL_TEXT, actions: [...actions, { name: 'handoff_to_human', input: { reason: 'AI хариугаа дуусгаж амжаагүй' } }], usage };
      }
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (text) lastText = text;
      const calls = res.content.filter((b) => b.type === 'tool_use');
      if (calls.some((c) => c.name === 'think_harder')) return { escalate: true, usage };
      actions.push(...calls.map((c) => ({ name: c.name, input: c.input || {} })));
      if (!calls.length || res.stop_reason !== 'tool_use') return { text: lastText, actions, usage };
      convo.push({ role: 'assistant', content: res.content });
      convo.push({
        role: 'user',
        content: calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: 'ok' })),
      });
    }
    return { text: lastText, actions, usage };
  }

  return {
    async respond({ system, brand, history }) {
      const messages = toApiMessages(history);
      let out = await runOnce(model, system, brand, messages, hardModel && hardModel !== model);
      let used = model;
      if (out.escalate) {
        const first = out.usage;
        out = await runOnce(hardModel, system, brand, messages, false);
        out.usage.input += first.input; out.usage.output += first.output;
        used = hardModel;
      }
      return { ...out, model: used };
    },
  };
}
