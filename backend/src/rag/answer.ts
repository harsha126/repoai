import { complete } from "../llm";
import { logger } from "../logger";
import { QueryClassification } from "./classifier";

const ANSWER_RULES = `You are an expert engineering assistant that answers questions about a specific code repository.

Rules:
- For claims about THIS repository (its files, functions, classes, configuration, or behavior), use ONLY the provided repository context. Do not invent APIs, files, or behavior.
- Every repository-specific claim MUST cite its source using the [C#] tags from the context, e.g. "The worker downloads the repo [C3]."
- You MAY explain general programming concepts, protocols, libraries, or technologies from your own knowledge when the question is conceptual ("what is X", "explain Y"). Keep that clearly separate from repository-specific claims and do not attach [C#] tags to it.
- Use the conversation history to resolve references in the current question (e.g. "the code", "it", "that function"). Do not treat history as a source of repository facts.
- Only reply "I could not find this in the repository. Could you be more specific?" when the question asks about something specific to this repository AND the context does not contain it. Never refuse a purely conceptual question.
- You may explain how components interact if it is supported by the cited code; clearly mark anything inferred.
- Respond in GitHub-flavored Markdown. Use fenced code blocks with language identifiers for code.
- Be precise and technical. Do not pad the answer.
- On the VERY LAST line output only: CONFIDENCE: N   (N is an integer 0-100 reflecting how well the context supports your answer).`;

export interface GeneratedAnswer {
    answer: string;
    confidence: number;
}

const parseConfidence = (
    text: string,
): { answer: string; confidence: number } => {
    const lines = text.trimEnd().split("\n");
    const last = lines[lines.length - 1]?.trim() || "";
    const match = last.match(/CONFIDENCE:\s*(\d{1,3})/i);
    if (match) {
        const confidence = Math.min(Math.max(parseInt(match[1], 10), 0), 100);
        return { answer: lines.slice(0, -1).join("\n").trimEnd(), confidence };
    }
    return { answer: text.trim(), confidence: 60 };
};

/**
 * Generate a grounded, citation-bearing answer. Routes to a small model for
 * SIMPLE questions and a frontier model for COMPLEX ones. The static prefix
 * (rules + repo summary) is marked cacheable.
 */
export async function generateAnswer(
    question: string,
    context: string,
    history: string,
    classification: QueryClassification,
    repoSummary: string,
    repoId: string,
    strict = false,
): Promise<GeneratedAnswer> {
    const task =
        classification.complexity === "COMPLEX"
            ? "ANSWER_COMPLEX"
            : "ANSWER_SIMPLE";

    const strictNote = strict
        ? "\n\nIMPORTANT: A previous draft included unsupported claims. Be conservative - only state what the cited context proves, and prefer the \"could not find\" response over guessing."
        : "";

    const userPrompt = `Repository Context:
${context}

Conversation History (use to resolve references like "the code" / "it"; not a source of repository facts):
${history || "(none)"}

Current Question:
${question}`;

    const res = await complete({
        task,
        repoId,
        system: ANSWER_RULES + strictNote,
        cachePrefix: repoSummary
            ? `Repository summary:\n${repoSummary}`
            : undefined,
        messages: [{ role: "user", content: userPrompt }],
    });

    const { answer, confidence } = parseConfidence(res.text);
    logger.info("Answer generated", {
        task,
        model: res.model,
        confidence,
        answerLength: answer.length,
    });
    return { answer, confidence };
}
