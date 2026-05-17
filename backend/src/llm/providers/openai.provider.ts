import OpenAI from "openai";
import { env } from "../../config/env";
import { callWithRetry } from "../retry";
import {
    CompleteParams,
    LLMProvider,
    ModelSpec,
    ProviderResult,
} from "../types";

const useOpenRouter = process.env.USE_OPENROUTER === "true";

const client = new OpenAI(
    useOpenRouter
        ? {
              apiKey: process.env.OPENROUTER_API_KEY,
              baseURL: "https://openrouter.ai/api/v1",
              defaultHeaders: {
                  "HTTP-Referer": "https://repoai.local",
                  "X-Title": "RepoAI",
              },
          }
        : { apiKey: env.openaiApiKey },
);

const resolveModel = (model: string): string =>
    useOpenRouter && !model.includes("/") ? "openai/" + model : model;

const buildSystem = (params: CompleteParams): string =>
    [params.cachePrefix, params.system].filter(Boolean).join("\n\n");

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
                    model: resolveModel(spec.model),
                    temperature: params.temperature ?? spec.temperature,
                    max_tokens: params.maxTokens ?? spec.maxTokens,
                    messages,
                    ...(params.jsonMode
                        ? { response_format: { type: "json_object" as const } }
                        : {}),
                }),
            (useOpenRouter ? "openrouter" : "openai") + ":" + spec.model,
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

export const embedBatch = async (
    texts: string[],
    model: string,
): Promise<EmbeddingResult> => {
    const response = await callWithRetry(
        () =>
            client.embeddings.create({
                model: resolveModel(model),
                input: texts.map((t) => t.replace(/\n/g, " ")),
            }),
        (useOpenRouter ? "openrouter" : "openai") + "-embed:" + model,
    );
    return {
        embeddings: response.data.map((d) => d.embedding),
        promptTokens: response.usage?.prompt_tokens || 0,
    };
};
