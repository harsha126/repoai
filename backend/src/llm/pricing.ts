/** USD price per 1M tokens. */
export interface ModelPricing {
    inputPer1M: number;
    cachedInputPer1M: number;
    outputPer1M: number;
}

/**
 * Approximate public pricing (USD / 1M tokens). Used only for cost estimates in
 * observability - not billing. Update as provider pricing changes.
 */
const PRICING: Record<string, ModelPricing> = {
    "gpt-4o-mini": { inputPer1M: 0.15, cachedInputPer1M: 0.075, outputPer1M: 0.6 },
    "gpt-4o": { inputPer1M: 2.5, cachedInputPer1M: 1.25, outputPer1M: 10 },
    "gpt-4.1": { inputPer1M: 2.0, cachedInputPer1M: 0.5, outputPer1M: 8 },
    "gpt-4.1-mini": { inputPer1M: 0.4, cachedInputPer1M: 0.1, outputPer1M: 1.6 },
    "gpt-4.1-nano": { inputPer1M: 0.1, cachedInputPer1M: 0.025, outputPer1M: 0.4 },
    "claude-sonnet-4-6": { inputPer1M: 3, cachedInputPer1M: 0.3, outputPer1M: 15 },
    "claude-sonnet-4-5": { inputPer1M: 3, cachedInputPer1M: 0.3, outputPer1M: 15 },
    "claude-haiku-4-5-20251001": {
        inputPer1M: 1,
        cachedInputPer1M: 0.1,
        outputPer1M: 5,
    },
    "claude-haiku-4-5": { inputPer1M: 1, cachedInputPer1M: 0.1, outputPer1M: 5 },
    "text-embedding-3-small": {
        inputPer1M: 0.02,
        cachedInputPer1M: 0.02,
        outputPer1M: 0,
    },
    "text-embedding-3-large": {
        inputPer1M: 0.13,
        cachedInputPer1M: 0.13,
        outputPer1M: 0,
    },
};

const FALLBACK: ModelPricing = {
    inputPer1M: 1,
    cachedInputPer1M: 0.25,
    outputPer1M: 4,
};

/**
 * Estimate the USD cost of a call. `cachedTokens` is the subset of
 * `promptTokens` that was served from a prompt cache.
 */
export const estimateCost = (
    model: string,
    promptTokens: number,
    cachedTokens: number,
    completionTokens: number,
): number => {
    const p = PRICING[model] || FALLBACK;
    const uncached = Math.max(promptTokens - cachedTokens, 0);
    const cost =
        (uncached / 1_000_000) * p.inputPer1M +
        (cachedTokens / 1_000_000) * p.cachedInputPer1M +
        (completionTokens / 1_000_000) * p.outputPer1M;
    return Number(cost.toFixed(6));
};
