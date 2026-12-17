// Approximate Claude API prices in USD per million tokens (Anthropic first-party rates, 2026-11).
// Override with BOT_MODEL_PRICES='{"model-id":{"input":1,"output":5}}' when prices change.
const DEFAULT_PRICES = {
  'claude-haiku-5-5': { input: 0.10, output: 0.50 },
  'claude-sonnet-5-5': { input: 2.00, output: 10.00 },
  'claude-opus-5-5': { input: 4.00, output: 20.00 },
};

export function modelPrices(raw = process.env.BOT_MODEL_PRICES) {
  if (!raw) return DEFAULT_PRICES;
  try { return { ...DEFAULT_PRICES, ...JSON.parse(raw) }; } catch { return DEFAULT_PRICES; }
}

/** USD for the given token counts, or null when the model's price is unknown. */
export function costUsd(model, inputTokens, outputTokens, prices = modelPrices()) {
  const p = prices[model];
  if (!p) return null;
  return (Number(inputTokens) * p.input + Number(outputTokens) * p.output) / 1e6;
}
