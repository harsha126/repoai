import OpenAI from "openai";
import { env } from "../../config/env";
import { callWithRetry } from "../retry";
import {
    CompleteParams,
    LLMProvider,
    ModelSpec,
    ProviderResult,
} from "../types";

const client = new OpenAI({ apiKey: env.openaiApiKey });

const buildSystem = (params: CompleteParams): string =>
    [params.cachePrefix, params.system].filter(Boolean).join("\n\n");

/**
 * OpenAI chat-completions provider. Prompt caching is automatic for prefixes
 * over ~1024 tokens, so no explicit cache markers are needed.
 */
export const openaiProvider: LLMProvider = {
    async complete(
        params: CompleteParams,
        spec: ModelSpec,
    ): Promise<ProviderResult> {
        const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
        const system = buildSystem(params);
        if (system) messages.push({ role: "system", content: system });
        for (const m of params.messages) {
            messages.push({ role: m.role, content: m.content });
        }

        const completion = await callWithRetry(
            () =>
                client.chat.completions.create({
                    model: spec.model,
                    temperature: params.temperature ?? spec.temperature,
                    max_tokens: params.maxTokens ?? spec.maxTokens,
                    messages,
                    ...(params.jsonMode
                        ? { response_format: { type: "json_object" as const } }
                        : {}),
                }),
            `openai:${spec.model}`,
        );

        const usage = completion.usage;
        return {
            text: completion.choices[0]?.message?.content || "",
            usage: {
                promptTokens: usage?.prompt_tokens || 0,
                completionTokens: usage?.completion_tokens || 0,
                cachedTokens: usage?.prompt_tokens_details?.cached_tokens || 0,
            },
        };
    },
};

export interface EmbeddingResult {
    embeddings: number[][];
    promptTokens: number;
}

/** Generate embeddings for a batch of texts via the OpenAI embeddings API. */
export const embedBatch = async (
    texts: string[],
    model: string,
): Promise<EmbeddingResult> => {
    const response = await callWithRetry(
        () =>
            client.embeddings.create({
                model,
                input: texts.map((t) => t.replace(/\n/g, " ")),
            }),
        `openai-embed:${model}`,
    );
    return {
        embeddings: response.data.map((d) => d.embedding),
        promptTokens: response.usage?.prompt_tokens || 0,
    };
};
