import { complete, parseJson } from "../llm";
import { logger } from "../logger";

export interface MetricScores {
    faithfulness: number;
    answerCorrectness: number;
    contextPrecision: number;
    contextRecall: number;
    answerRelevancy: number;
}

export interface ScoreInput {
    question: string;
    answer: string;
    goldenAnswer: string;
    contextText: string;
    contextFilePaths: string[];
    goldenFilePaths: string[];
}

const clamp01 = (n: number): number =>
    Number.isFinite(n) ? Math.min(Math.max(n, 0), 1) : 0;

/**
 * Context recall is deterministic: the fraction of golden source files that the
 * retriever actually surfaced. No LLM needed.
 */
const contextRecall = (
    contextFilePaths: string[],
    goldenFilePaths: string[],
): number => {
    if (goldenFilePaths.length === 0) return 1;
    const retrieved = new Set(contextFilePaths);
    const hit = goldenFilePaths.filter((p) => retrieved.has(p)).length;
    return clamp01(hit / goldenFilePaths.length);
};

/**
 * RAGAS-style evaluation. Faithfulness, answer correctness, context precision
 * and answer relevancy are graded by the eval model in one judged call;
 * context recall is computed deterministically from file overlap.
 */
export async function scoreAnswer(input: ScoreInput): Promise<MetricScores> {
    const recall = contextRecall(
        input.contextFilePaths,
        input.goldenFilePaths,
    );

    const prompt = `You are a strict RAG evaluation judge. Score the following from 0.0 to 1.0.

Question:
${input.question}

Reference (golden) answer:
${input.goldenAnswer}

Generated answer:
${input.answer}

Retrieved context given to the system:
${input.contextText.slice(0, 8000)}

Score these metrics:
- faithfulness: are all claims in the generated answer supported by the retrieved context?
- answerCorrectness: does the generated answer match the reference answer in facts?
- contextPrecision: how much of the retrieved context is actually relevant to the question?
- answerRelevancy: does the generated answer directly address the question?

Return JSON only:
{ "faithfulness": 0.0, "answerCorrectness": 0.0, "contextPrecision": 0.0, "answerRelevancy": 0.0 }`;

    try {
        const res = await complete({
            task: "EVAL",
            jsonMode: true,
            messages: [{ role: "user", content: prompt }],
        });
        const j = parseJson<Record<string, number>>(res.text, {});
        return {
            faithfulness: clamp01(j.faithfulness),
            answerCorrectness: clamp01(j.answerCorrectness),
            contextPrecision: clamp01(j.contextPrecision),
            contextRecall: recall,
            answerRelevancy: clamp01(j.answerRelevancy),
        };
    } catch (error) {
        logger.warn("Metric scoring failed for one question", {
            error: (error as Error).message,
        });
        return {
            faithfulness: 0,
            answerCorrectness: 0,
            contextPrecision: 0,
            contextRecall: recall,
            answerRelevancy: 0,
        };
    }
}
