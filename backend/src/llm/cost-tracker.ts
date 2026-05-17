import { prisma } from "../prisma";
import { logger } from "../logger";
import { CompleteResult, LLMTask } from "./types";

/**
 * Persist a single LLM/embedding call's cost and tokens. Fire-and-forget: a
 * logging failure must never break the request that triggered it.
 */
export const recordCost = (
    task: LLMTask | "EMBED",
    result: Pick<CompleteResult, "provider" | "model" | "usage" | "latencyMs">,
    repoId?: string,
): void => {
    const { provider, model, usage, latencyMs } = result;

    logger.info("llm_cost", {
        task,
        provider,
        model,
        promptTokens: usage.promptTokens,
        cachedTokens: usage.cachedTokens,
        completionTokens: usage.completionTokens,
        costUsd: usage.costUsd,
        latencyMs,
        repoId,
    });

    prisma.llmCostLog
        .create({
            data: {
                repoId: repoId || null,
                task,
                provider,
                model,
                promptTokens: usage.promptTokens,
                cachedTokens: usage.cachedTokens,
                completionTokens: usage.completionTokens,
                costUsd: usage.costUsd,
                latencyMs,
            },
        })
        .catch((error) => {
            logger.warn("Failed to persist LLM cost log", {
                task,
                error: (error as Error).message,
            });
        });
};
