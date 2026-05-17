import Anthropic from "@anthropic-ai/sdk";
import { env } from "../../config/env";
import { callWithRetry } from "../retry";
import {
    CompleteParams,
    LLMProvider,
    ModelSpec,
    ProviderResult,
} from "../types";

const client = new Anthropic({ apiKey: env.anthropicApiKey });

const buildSystem = (params: CompleteParams): string =>
    [params.cachePrefix, params.system].filter(Boolean).join("\n\n");

/**
 * Anthropic Messages provider. JSON output is forced with an assistant prefill
 * of `{`; prompt caching marks the (static) system block as ephemeral.
 */
export const anthropicProvider: LLMProvider = {
    async complete(
        params: CompleteParams,
        spec: ModelSpec,
    ): Promise<ProviderResult> {
        const systemText = buildSystem(params);

        const messages: Anthropic.MessageParam[] = params.messages.map((m) => ({
            role: m.role,
            content: m.content,
        }));

        // Force JSON by prefilling the assistant turn with an opening brace.
        const jsonPrefill = params.jsonMode;
        if (jsonPrefill) {
            messages.push({ role: "assistant", content: "{" });
        }

        const system: Anthropic.MessageCreateParams["system"] = systemText
            ? env.enablePromptCaching
                ? [
                      {
                          type: "text",
                          text: systemText,
                          cache_control: { type: "ephemeral" },
                      },
                  ]
                : systemText
            : undefined;

        const response = await callWithRetry(
            () =>
                client.messages.create({
                    model: spec.model,
                    max_tokens: params.maxTokens ?? spec.maxTokens,
                    temperature: params.temperature ?? spec.temperature,
                    ...(system ? { system } : {}),
                    messages,
                }),
            `anthropic:${spec.model}`,
        );

        let text = response.content
            .filter((b): b is Anthropic.TextBlock => b.type === "text")
            .map((b) => b.text)
            .join("");
        if (jsonPrefill) text = "{" + text;

        const usage = response.usage;
        const cacheCreate = usage.cache_creation_input_tokens || 0;
        const cacheRead = usage.cache_read_input_tokens || 0;
        return {
            text,
            usage: {
                promptTokens: usage.input_tokens + cacheCreate + cacheRead,
                completionTokens: usage.output_tokens,
                cachedTokens: cacheRead,
            },
        };
    },
};
