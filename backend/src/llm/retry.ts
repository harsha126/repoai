import { logger } from "../logger";

/**
 * Call an async function with exponential backoff on rate-limit / transient
 * errors. Shared by all LLM and embedding providers.
 */
export async function callWithRetry<T>(
    fn: () => Promise<T>,
    label = "llm",
    maxRetries = 5,
    baseDelay = 1000,
): Promise<T> {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await fn();
        } catch (error: any) {
            const status = error?.status;
            const retryable =
                status === 429 ||
                status === 500 ||
                status === 502 ||
                status === 503 ||
                status === 529 ||
                error?.code === "rate_limit_exceeded";

            if (retryable && attempt < maxRetries) {
                const delay =
                    baseDelay * Math.pow(2, attempt) + Math.random() * 1000;
                logger.warn("LLM call rate-limited / transient error, retrying", {
                    label,
                    attempt: attempt + 1,
                    maxRetries,
                    status,
                    delayMs: Math.round(delay),
                });
                await new Promise((r) => setTimeout(r, delay));
            } else {
                throw error;
            }
        }
    }
    throw new Error(`Max retries exceeded for ${label}`);
}
