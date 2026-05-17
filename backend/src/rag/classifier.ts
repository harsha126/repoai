import { z } from "zod";
import { complete, parseJson } from "../llm";
import { logger } from "../logger";

export type QueryIntent =
    | "OVERVIEW"
    | "FACTUAL"
    | "HOW_IT_WORKS"
    | "DEBUG"
    | "USAGE"
    | "ARCHITECTURE";

export interface QueryClassification {
    intent: QueryIntent;
    complexity: "SIMPLE" | "COMPLEX";
    needsExpansion: boolean;
    rewrittenQuery: string;
    targetSymbols: string[];
}

const schema = z.object({
    intent: z.enum([
        "OVERVIEW",
        "FACTUAL",
        "HOW_IT_WORKS",
        "DEBUG",
        "USAGE",
        "ARCHITECTURE",
    ]),
    complexity: z.enum(["SIMPLE", "COMPLEX"]),
    needsExpansion: z.boolean(),
    rewrittenQuery: z.string().min(1),
    targetSymbols: z.array(z.string()),
});

/**
 * Classify a question and rewrite it for code search in a single small-model
 * call. Replaces the brittle keyword heuristics (isOverviewQuestion /
 * detectComplexQuestion / rewriteQuestion). Drives retrieval depth and which
 * answer model is used.
 */
export async function classifyQuery(
    question: string,
    repoSummary: string,
    history: string,
    repoId?: string,
): Promise<QueryClassification> {
    const fallback: QueryClassification = {
        intent: "FACTUAL",
        complexity: "SIMPLE",
        needsExpansion: false,
        rewrittenQuery: question,
        targetSymbols: [],
    };

    const prompt = `Classify a developer's question about a codebase and rewrite it for code search.

Repository summary:
${repoSummary || "(not available)"}

Recent conversation:
${history || "(none)"}

Question: "${question}"

Return JSON only:
{
  "intent": one of OVERVIEW | FACTUAL | HOW_IT_WORKS | DEBUG | USAGE | ARCHITECTURE,
  "complexity": "SIMPLE" for a narrow lookup, "COMPLEX" for broad/multi-part/architectural questions,
  "needsExpansion": true if answering well needs several sub-questions,
  "rewrittenQuery": the question rewritten with concrete technical terms and likely identifiers,
  "targetSymbols": array of likely function/class/file names to search for (may be empty)
}

Use OVERVIEW only for "what is this repo / give me a summary" style questions.`;

    try {
        const res = await complete({
            task: "CLASSIFY",
            jsonMode: true,
            repoId,
            messages: [{ role: "user", content: prompt }],
        });
        const parsed = schema.safeParse(parseJson(res.text, {}));
        if (!parsed.success) {
            logger.warn("Classifier output failed validation, using fallback");
            return fallback;
        }
        logger.info("Query classified", {
            intent: parsed.data.intent,
            complexity: parsed.data.complexity,
        });
        return parsed.data;
    } catch (error) {
        logger.warn("Classification failed, using fallback", {
            error: (error as Error).message,
        });
        return fallback;
    }
}

/**
 * Expand a broad question into 3-5 focused sub-questions to widen retrieval.
 */
export async function expandQuery(
    question: string,
    repoSummary: string,
    repoId?: string,
): Promise<string[]> {
    const prompt = `A developer asked a broad question about a codebase. Generate 3-5 specific sub-questions that together would answer it comprehensively (architecture, implementation, usage, data structures, key logic).

Question: "${question}"
Repository summary: "${repoSummary}"

Return JSON only: { "subQueries": ["...", "..."] }`;

    try {
        const res = await complete({
            task: "EXPAND",
            jsonMode: true,
            repoId,
            messages: [{ role: "user", content: prompt }],
        });
        const parsed = parseJson<{ subQueries: string[] }>(res.text, {
            subQueries: [],
        });
        const subs = Array.isArray(parsed.subQueries)
            ? parsed.subQueries.filter((s) => typeof s === "string" && s.trim())
            : [];
        return subs.length > 0 ? subs.slice(0, 5) : [question];
    } catch (error) {
        logger.warn("Query expansion failed, using original question", {
            error: (error as Error).message,
        });
        return [question];
    }
}
