export type Provider = "openai" | "anthropic" | "openrouter";

/**
 * Logical tasks in the RAG pipeline. Each maps to a provider+model via the
 * model router, so cheap tasks run on small models and answer generation can
 * run on a frontier model.
 */
export type LLMTask =
    | "CLASSIFY"
    | "REWRITE"
    | "EXPAND"
    | "RERANK"
    | "SUMMARIZE"
    | "CONTEXTUALIZE"
    | "ANSWER_SIMPLE"
    | "ANSWER_COMPLEX"
    | "VERIFY"
    | "EVAL";

export interface ChatMessage {
    role: "user" | "assistant";
    content: string;
}

export interface CompleteParams {
    task: LLMTask;
    /** Dynamic system instructions. */
    system?: string;
    messages: ChatMessage[];
    /** Overrides the task's default temperature. */
    temperature?: number;
    /** Overrides the task's default max output tokens. */
    maxTokens?: number;
    /** Request strict JSON output. */
    jsonMode?: boolean;
    /** Large static content (rules, repo summary) eligible for prompt caching. */
    cachePrefix?: string;
    /** Repo id for cost attribution. */
    repoId?: string;
}

export interface LLMUsage {
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    costUsd: number;
}

export interface CompleteResult {
    text: string;
    provider: Provider;
    model: string;
    usage: LLMUsage;
    latencyMs: number;
}

export interface ModelSpec {
    provider: Provider;
    model: string;
    temperature: number;
    maxTokens: number;
}

/** Raw token counts returned by a provider before cost is computed. */
export interface ProviderUsage {
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
}

export interface ProviderResult {
    text: string;
    usage: ProviderUsage;
}

export interface LLMProvider {
    complete(params: CompleteParams, spec: ModelSpec): Promise<ProviderResult>;
}
