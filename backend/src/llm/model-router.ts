import { env } from "../config/env";
import { logger } from "../logger";
import { LLMTask, ModelSpec, Provider } from "./types";

/**
 * Default task -> "provider:model" routing. Cheap small models handle the
 * mechanical sub-tasks; a frontier model handles complex answer generation and
 * evaluation. Any entry is overridable with a MODEL_<TASK> env var.
 */
const DEFAULT_ROUTING: Record<LLMTask, string> = {
    CLASSIFY: "openai:gpt-4o-mini",
    REWRITE: "openai:gpt-4o-mini",
    EXPAND: "openai:gpt-4o-mini",
    RERANK: "openai:gpt-4o-mini",
    SUMMARIZE: "openai:gpt-4o-mini",
    CONTEXTUALIZE: "openai:gpt-4o-mini",
    ANSWER_SIMPLE: "openai:gpt-4o-mini",
    ANSWER_COMPLEX: "anthropic:claude-sonnet-4-6",
    VERIFY: "openai:gpt-4o-mini",
    EVAL: "anthropic:claude-sonnet-4-6",
};

const TEMPERATURE: Record<LLMTask, number> = {
    CLASSIFY: 0,
    REWRITE: 0,
    EXPAND: 0.3,
    RERANK: 0,
    SUMMARIZE: 0,
    CONTEXTUALIZE: 0,
    ANSWER_SIMPLE: 0,
    ANSWER_COMPLEX: 0,
    VERIFY: 0,
    EVAL: 0,
};

const MAX_TOKENS: Record<LLMTask, number> = {
    CLASSIFY: 600,
    REWRITE: 400,
    EXPAND: 600,
    RERANK: 1500,
    SUMMARIZE: 1500,
    CONTEXTUALIZE: 250,
    ANSWER_SIMPLE: 2000,
    ANSWER_COMPLEX: 4000,
    VERIFY: 1500,
    EVAL: 2000,
};

/** When the routed provider has no API key, fall back to this OpenAI model. */
const OPENAI_FALLBACK: Record<LLMTask, string> = {
    CLASSIFY: "gpt-4o-mini",
    REWRITE: "gpt-4o-mini",
    EXPAND: "gpt-4o-mini",
    RERANK: "gpt-4o-mini",
    SUMMARIZE: "gpt-4o-mini",
    CONTEXTUALIZE: "gpt-4o-mini",
    ANSWER_SIMPLE: "gpt-4o-mini",
    ANSWER_COMPLEX: "gpt-4.1",
    VERIFY: "gpt-4o-mini",
    EVAL: "gpt-4.1",
};

const parse = (raw: string): { provider: Provider; model: string } => {
    const idx = raw.indexOf(":");
    if (idx === -1) return { provider: "openai", model: raw };
    const provider = raw.slice(0, idx).trim().toLowerCase();
    const model = raw.slice(idx + 1).trim();
    return {
        provider: provider === "anthropic" ? "anthropic" : "openai",
        model,
    };
};

/**
 * Resolve the concrete model for a task. Reads MODEL_<TASK> env override, then
 * falls back to the default routing. If Anthropic is selected but no key is
 * configured, transparently degrades to an OpenAI model.
 */
export const resolveModel = (task: LLMTask): ModelSpec => {
    const raw = process.env[`MODEL_${task}`] || DEFAULT_ROUTING[task];
    let { provider, model } = parse(raw);

    if (provider === "anthropic" && !env.anthropicApiKey) {
        logger.warn("Anthropic not configured, falling back to OpenAI", {
            task,
            requested: model,
        });
        provider = "openai";
        model = OPENAI_FALLBACK[task];
    }

    return {
        provider,
        model,
        temperature: TEMPERATURE[task],
        maxTokens: MAX_TOKENS[task],
    };
};
