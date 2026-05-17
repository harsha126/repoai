import crypto from "crypto";
import IORedis from "ioredis";
import { env } from "../config/env";
import { logger } from "../logger";

/**
 * Dedicated Redis connection for RAG caching, separate from the BullMQ queue
 * and pub/sub clients so cache traffic never blocks job processing.
 */
const cache = new IORedis({
    host: process.env.REDIS_HOST || "localhost",
    port: parseInt(process.env.REDIS_PORT || "6379", 10),
    maxRetriesPerRequest: null,
    lazyConnect: false,
});

cache.on("error", (err) => {
    logger.warn("Redis cache connection error", { error: err.message });
});

const sha = (input: string): string =>
    crypto.createHash("sha256").update(input).digest("hex");

const EMBED_PREFIX = "embed:v1:";
const ANSWER_PREFIX = "answer:v1:";
const CONTEXT_PREFIX = "ctx:v1:";

const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
        return await fn();
    } catch (error) {
        logger.warn("Cache operation failed, continuing without cache", {
            error: (error as Error).message,
        });
        return fallback;
    }
};

// --- Embedding cache -------------------------------------------------------

export const getCachedEmbedding = (
    model: string,
    text: string,
): Promise<number[] | null> =>
    safe(async () => {
        const raw = await cache.get(EMBED_PREFIX + sha(model + "\n" + text));
        return raw ? (JSON.parse(raw) as number[]) : null;
    }, null);

export const setCachedEmbedding = (
    model: string,
    text: string,
    embedding: number[],
): Promise<void> =>
    safe(async () => {
        await cache.set(
            EMBED_PREFIX + sha(model + "\n" + text),
            JSON.stringify(embedding),
            "EX",
            env.embedCacheTtl,
        );
    }, undefined);

// --- Contextual-chunk prefix cache ----------------------------------------

export const getCachedContext = (
    contentHash: string,
): Promise<string | null> =>
    safe(async () => cache.get(CONTEXT_PREFIX + contentHash), null);

export const setCachedContext = (
    contentHash: string,
    prefix: string,
): Promise<void> =>
    safe(async () => {
        await cache.set(
            CONTEXT_PREFIX + contentHash,
            prefix,
            "EX",
            env.embedCacheTtl,
        );
    }, undefined);

export const hashText = (text: string): string => sha(text);

// --- Response cache --------------------------------------------------------

const normalizeQuestion = (q: string): string =>
    q.trim().toLowerCase().replace(/\s+/g, " ");

const answerKey = (repoId: string, question: string): string =>
    `${ANSWER_PREFIX}${repoId}:${sha(normalizeQuestion(question))}`;

export const getCachedResponse = <T>(
    repoId: string,
    question: string,
): Promise<T | null> =>
    safe(async () => {
        const raw = await cache.get(answerKey(repoId, question));
        return raw ? (JSON.parse(raw) as T) : null;
    }, null);

export const setCachedResponse = (
    repoId: string,
    question: string,
    value: unknown,
): Promise<void> =>
    safe(async () => {
        await cache.set(
            answerKey(repoId, question),
            JSON.stringify(value),
            "EX",
            env.responseCacheTtl,
        );
    }, undefined);

/** Drop every cached answer for a repo (call after re-ingestion). */
export const invalidateRepoResponses = (repoId: string): Promise<void> =>
    safe(async () => {
        const pattern = `${ANSWER_PREFIX}${repoId}:*`;
        let cursor = "0";
        do {
            const [next, keys] = await cache.scan(
                cursor,
                "MATCH",
                pattern,
                "COUNT",
                200,
            );
            cursor = next;
            if (keys.length) await cache.del(...keys);
        } while (cursor !== "0");
        logger.info("Invalidated cached responses for repo", { repoId });
    }, undefined);
