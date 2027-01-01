#!/usr/bin/env node
// Runs evals/<brand>.jsonl against the real model and prints a pass/fail report.
// Usage: ANTHROPIC_API_KEY=... npm run eval [-- chipmo|entry] [--model claude-haiku-5-5]
// expect: answer (no hand-off; must/must_not substrings) | lead (save_lead, or asks for the phone) |
//         handoff (handoff_to_human) | price_offer (send_price_offer)
// images: topics send_images must include
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createLlm } from '../src/bot/llm.js';
import { BRANDS } from '../src/bot/brands.js';
import { systemPromptFor } from '../src/bot/prompt.js';

const args = process.argv.slice(2);
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : (process.env.BOT_MODEL || 'claude-haiku-5-5');
const hardModel = process.env.BOT_MODEL_HARD || 'claude-sonnet-5-5';
const brands = args.filter((a) => BRANDS[a]);
if (!process.env.ANTHROPIC_API_KEY) { console.error('Set ANTHROPIC_API_KEY'); process.exit(2); }
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const llm = createLlm({ apiKey: process.env.ANTHROPIC_API_KEY, model, hardModel });

function judge(c, out) {
  const names = new Set(out.actions.map((a) => a.name));
  const text = out.text || '';
  const problems = [];
  if (c.expect === 'answer' && names.has('handoff_to_human')) problems.push('handed off');
  if (c.expect === 'answer' && !text) problems.push('empty reply');
  if (c.expect === 'lead' && !names.has('save_lead') && !/утас|дугаар|phone/i.test(text)) problems.push('no lead / no phone ask');
  if (c.expect === 'handoff' && !names.has('handoff_to_human')) problems.push('no hand-off');
  if (c.expect === 'price_offer' && !names.has('send_price_offer')) problems.push('no price offer');
  const topics = out.actions.filter((a) => a.name === 'send_images').flatMap((a) => a.input?.topics || []);
  for (const k of c.images || []) if (!topics.includes(k) && !(names.has('send_price_offer') && k !== 'customers')) problems.push(`image ${k} not sent`);
  for (const s of c.must_include || []) if (!text.includes(s)) problems.push(`missing "${s}"`);
  for (const s of c.must_not_include || []) if (text.includes(s)) problems.push(`contains "${s}"`);
  return problems;
}

let failed = 0, total = 0;
for (const key of brands.length ? brands : Object.keys(BRANDS)) {
  const cases = readFileSync(path.join(root, 'evals', `${key}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const system = systemPromptFor(key);
  const brand = { key, ...BRANDS[key] };
  console.log(`\n## ${key} (${cases.length} cases, ${model})`);
  for (const c of cases) {
    total++;
    try {
      const out = await llm.respond({ system, brand, history: [...(c.history || []), { role: 'user', text: c.q }] });
      const p = judge(c, out);
      if (p.length) failed++;
      console.log(`${p.length ? 'FAIL' : 'pass'}  [${c.expect}] ${c.q}${p.length ? `\n      ${p.join('; ')}\n      reply: ${(out.text || '').slice(0, 200)}  actions: ${out.actions.map((a) => a.name).join(',')}` : ''}`);
    } catch (e) {
      failed++;
      console.log(`ERROR [${c.expect}] ${c.q}: ${e.message}`);
    }
  }
}
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
