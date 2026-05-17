import { logger } from "../logger";
import { env } from "../config/env";
import { getCachedEmbedding, setCachedEmbedding } from "../rag/cache";
import { resolveModel } from "./model-router";
import { estimateCost } from "./pricing";
import { recordCost } from "./cost-tracker";
import { openaiProvider, embedBatch } from "./providers/openai.provider";
import { anthropicProvider } from "./providers/anthropic.provider";
import { CompleteParams, CompleteResult, LLMProvider } from "./types";

export * from "./types";

const providers: Record<string, LLMProvider> = {
    openai: openaiProvider,
    anthropic: anthropicProvider,
};

/**
 * Provider-agnostic LLM facade. Resolves the task to a concrete model, calls
 * the right provider, computes cost, and records observability.
 */
export const complete = async (
    params: CompleteParams,
): Promise<CompleteResult> => {
    const spec = resolveModel(params.task);
    const provider = providers[spec.provider];
    const started = Date.now();

    const raw = await provider.complete(params, spec);
    const latencyMs = Date.now() - started;

    const costUsd = estimateCost(
        spec.model,
        raw.usage.promptTokens,
        raw.usage.cachedTokens,
        raw.usage.completionTokens,
    );

    const result: CompleteResult = {
        text: raw.text,
        provider: spec.provider,
        model: spec.model,
        usage: { ...raw.usage, costUsd },
        latencyMs,
    };

    recordCost(params.task, result, params.repoId);
    return result;
};

/**
 * Parse a JSON object/array out of a model response, tolerating markdown
 * fences and surrounding prose. Returns `fallback` if nothing parses.
 */
export const parseJson = <T>(text: string, fallback: T): T => {
    if (!text) return fallback;
    let cleaned = text.trim();
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "");
    try {
        return JSON.parse(cleaned) as T;
    } catch {
        // Fall back to extracting the first balanced object/array.
        const firstObj = cleaned.indexOf("{");
        const firstArr = cleaned.indexOf("[");
        const start =
            firstArr !== -1 && (firstArr < firstObj || firstObj === -1)
                ? firstArr
                : firstObj;
        const open = cleaned[start];
        const close = open === "[" ? "]" : "}";
        const end = cleaned.lastIndexOf(close);
        if (start !== -1 && end > start) {
            try {
                return JSON.parse(cleaned.slice(start, end + 1)) as T;
            } catch {
                /* fall through */
            }
        }
        logger.warn("Failed to parse JSON from model response");
        return fallback;
    }
};

const EMBED_BATCH_SIZE = 200;

/**
 * Embed many texts. Cache hits are reused; misses are batched and embedded with
 * controlled concurrency. Returned embeddings preserve input order.
 */
export const embed = async (
    texts: string[],
    repoId?: string,
): Promise<number[][]> => {
    const model = env.embeddingModel;
    const out: number[][] = new Array(texts.length);
    const misses: { index: number; text: string }[] = [];

    const cached = await Promise.all(
        texts.map((t) => getCachedEmbedding(model, t)),
    );
    cached.forEach((emb, i) => {
        if (emb) out[i] = emb;
        else misses.push({ index: i, text: texts[i] });
    });

    if (misses.length === 0) {
        logger.info("All embeddings served from cache", { count: texts.length });
        return out;
    }

    logger.info("Generating embeddings", {
        total: texts.length,
        cacheHits: texts.length - misses.length,
        toEmbed: misses.length,
    });

    const parallel = parseInt(process.env.OPENAI_PARALLEL_BATCHES || "5", 10);
    const delayMs = parseInt(process.env.OPENAI_BATCH_DELAY_MS || "100", 10);

    const batches: { index: number; text: string }[][] = [];
    for (let i = 0; i < misses.length; i += EMBED_BATCH_SIZE) {
        batches.push(misses.slice(i, i + EMBED_BATCH_SIZE));
    }

    for (let i = 0; i < batches.length; i += parallel) {
        const slice = batches.slice(i, i + parallel);
        await Promise.all(
            slice.map(async (batch) => {
                const started = Date.now();
                const { embeddings, promptTokens } = await embedBatch(
                    batch.map((b) => b.text),
                    model,
                );
                recordCost(
                    "EMBED",
                    {
                        provider: process.env.USE_OPENROUTER === "true" ? "openrouter" : "openai",
                        model,
                        usage: {
                            promptTokens,
                            completionTokens: 0,
                            cachedTokens: 0,
                            costUsd: estimateCost(model, promptTokens, 0, 0),
                        },
                        latencyMs: Date.now() - started,
                    },
                    repoId,
                );
                batch.forEach((item, j) => {
                    out[item.index] = embeddings[j];
                    void setCachedEmbedding(model, item.text, embeddings[j]);
                });
            }),
        );
        if (i + parallel < batches.length && delayMs > 0) {
            await new Promise((r) => setTimeout(r, delayMs));
        }
    }

    return out;
};

export const embedOne = async (
    text: string,
    repoId?: string,
): Promise<number[]> => (await embed([text], repoId))[0];

export const llm = { complete, embed, embedOne, parseJson };
