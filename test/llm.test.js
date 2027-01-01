import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlm, toApiMessages } from '../src/bot/llm.js';
import { brandForPage } from '../src/bot/brands.js';
import { systemPromptFor } from '../src/bot/prompt.js';

const chipmo = brandForPage('103941191433888');
const entry = brandForPage('1311047612094128');

function fakeClient(responses) {
  const reqs = [];
  return { reqs, messages: { create: async (r) => { reqs.push(r); return responses[Math.min(reqs.length - 1, responses.length - 1)]; } } };
}
const msg = (content, stop = 'end_turn') => ({ content, stop_reason: stop, usage: { input_tokens: 100, output_tokens: 10 } });

test('request shape: default model, cached system prompt, brand tools', async () => {
  const c = fakeClient([msg([{ type: 'text', text: 'Сайн уу' }])]);
  const llm = createLlm({ model: 'claude-haiku-5-5', hardModel: 'claude-sonnet-5-5', client: c });
  const out = await llm.respond({ system: 'S', brand: chipmo, history: [{ role: 'user', text: 'hi' }] });
  assert.equal(out.text, 'Сайн уу');
  assert.equal(c.reqs[0].model, 'claude-haiku-5-5');
  assert.deepEqual(c.reqs[0].system[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual(c.reqs[0].tools.map((t) => t.name), ['save_lead', 'handoff_to_human', 'note_unknown_question', 'send_price_offer', 'send_images', 'think_harder']);
  const c2 = fakeClient([msg([{ type: 'text', text: 'x' }])]);
  await createLlm({ model: 'm', hardModel: 'h', client: c2 }).respond({ system: 'S', brand: entry, history: [{ role: 'user', text: 'hi' }] });
  assert.ok(!c2.reqs[0].tools.some((t) => ['send_price_offer', 'send_images'].includes(t.name)));
});

test('tool loop: collects actions, sends tool results, returns final text', async () => {
  const c = fakeClient([
    msg([{ type: 'text', text: 'Утсаа үлдээнэ үү.' }, { type: 'tool_use', id: 't1', name: 'save_lead', input: { need: 'DEMO', phone: '9911' } }], 'tool_use'),
    msg([{ type: 'text', text: 'Баярлалаа, ажилтан холбогдоно.' }]),
  ]);
  const out = await createLlm({ model: 'm', hardModel: 'h', client: c }).respond({ system: 'S', brand: chipmo, history: [{ role: 'user', text: 'DEMO 9911' }] });
  assert.deepEqual(out.actions, [{ name: 'save_lead', input: { need: 'DEMO', phone: '9911' } }]);
  assert.equal(out.text, 'Баярлалаа, ажилтан холбогдоно.');
  assert.equal(c.reqs[1].messages.at(-1).content[0].type, 'tool_result');
});

test('think_harder re-runs the turn on the hard model', async () => {
  const c = fakeClient([
    msg([{ type: 'tool_use', id: 't1', name: 'think_harder', input: {} }], 'tool_use'),
    msg([{ type: 'text', text: 'Нарийн хариулт' }]),
  ]);
  const out = await createLlm({ model: 'haiku', hardModel: 'sonnet', client: c }).respond({ system: 'S', brand: chipmo, history: [{ role: 'user', text: '?' }] });
  assert.equal(out.model, 'sonnet');
  assert.equal(c.reqs[1].model, 'sonnet');
  assert.ok(!c.reqs[1].tools.some((t) => t.name === 'think_harder'));
  assert.equal(out.text, 'Нарийн хариулт');
});

test('refusal hands off', async () => {
  const c = fakeClient([msg([], 'refusal')]);
  const out = await createLlm({ model: 'm', hardModel: 'h', client: c }).respond({ system: 'S', brand: chipmo, history: [{ role: 'user', text: 'x' }] });
  assert.equal(out.actions[0].name, 'handoff_to_human');
  assert.ok(out.text);
});

test('room to think; an answer cut in the middle goes to a person, not to the customer', async () => {
  const ok = fakeClient([msg([{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Хариулт' }])]);
  await createLlm({ model: 'm', hardModel: 'h', client: ok }).respond({ system: 'S', brand: chipmo, history: [{ role: 'user', text: 'x' }] });
  assert.ok(ok.reqs[0].max_tokens >= 4000, 'max_tokens caps the thinking too');
  // The hard model spends everything on thinking, or stops in the middle of a sentence or of a lead.
  for (const content of [[{ type: 'thinking', thinking: '' }], [{ type: 'text', text: 'Үнэ нь 3,0' }, { type: 'tool_use', id: 't2', name: 'save_lead', input: { phone: '99' } }]]) {
    const c = fakeClient([msg([{ type: 'tool_use', id: 't1', name: 'think_harder', input: {} }], 'tool_use'), msg(content, 'max_tokens')]);
    const out = await createLlm({ model: 'm', hardModel: 'h', client: c }).respond({ system: 'S', brand: chipmo, history: [{ role: 'user', text: 'x' }] });
    assert.deepEqual(out.actions.map((a) => a.name), ['handoff_to_human']);
    assert.match(out.text, /ажилтан/); assert.doesNotMatch(out.text, /3,0/);
  }
});

test('toApiMessages merges same-role turns and starts with user', () => {
  assert.deepEqual(toApiMessages([
    { role: 'assistant', text: 'a' }, { role: 'user', text: 'b' }, { role: 'user', text: 'c' }, { role: 'assistant', text: 'd' },
  ]), [{ role: 'user', content: 'b\nc' }, { role: 'assistant', content: 'd' }]);
});

test('system prompts load each brand knowledge base and the price rules', () => {
  const c = systemPromptFor('chipmo');
  const e = systemPromptFor('entry');
  assert.match(c, /3,050,000₮/);
  assert.match(c, /send_price_offer/);
  assert.doesNotMatch(c, /9,350,000/);
  assert.match(e, /79,000₮/);
  assert.doesNotMatch(e, /send_price_offer/);
});

test('chipmo knowledge: partners, customers and technology are in the prompt', () => {
  const s = systemPromptFor('chipmo');
  for (const x of ['Chainway', 'SmartERP', 'Asterisk', 'Orchard', 'Artlab', 'IO Technology', 'Mobicom', 'Noyon', 'Naran Lifestyle', 'Passive UHF', 'send_images']) assert.ok(s.includes(x), x);
  assert.ok(!systemPromptFor('entry').includes('send_images'));
});
