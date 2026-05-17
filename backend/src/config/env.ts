import dotenv from "dotenv";
import { logger } from "../logger";

dotenv.config();

const bool = (name: string, fallback: boolean): boolean => {
    const v = process.env[name];
    if (v === undefined) return fallback;
    return v === "true" || v === "1";
};

const int = (name: string, fallback: number): number => {
    const v = parseInt(process.env[name] || "", 10);
    return Number.isNaN(v) ? fallback : v;
};

export const env = {
    openaiApiKey: process.env.OPENAI_API_KEY || "",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
    embeddingModel: process.env.EMBEDDING_MODEL || "text-embedding-3-small",
    enablePromptCaching: bool("ENABLE_PROMPT_CACHING", true),
    enableContextualChunks: bool("ENABLE_CONTEXTUAL_CHUNKS", true),
    responseCacheTtl: int("RAG_RESPONSE_CACHE_TTL", 86400),
    embedCacheTtl: int("RAG_EMBED_CACHE_TTL", 2592000),
};

/**
 * Validate critical configuration at process startup. Logs actionable warnings
 * rather than crashing so the app still boots in degraded mode.
 */
export const validateEnv = (): void => {
    if (!env.openaiApiKey) {
        logger.error(
            "OPENAI_API_KEY is not set - embeddings and OpenAI models will fail",
        );
    }
    if (!env.anthropicApiKey) {
        logger.warn(
            "ANTHROPIC_API_KEY is not set - tasks routed to Anthropic will fall back to OpenAI",
        );
    }
    logger.info("Environment validated", {
        embeddingModel: env.embeddingModel,
        promptCaching: env.enablePromptCaching,
        contextualChunks: env.enableContextualChunks,
        anthropicConfigured: !!env.anthropicApiKey,
    });
};
