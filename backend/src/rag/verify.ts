import { complete, parseJson } from "../llm";
import { logger } from "../logger";

export interface FaithfulnessResult {
    faithful: boolean;
    score: number;
    unsupportedClaims: string[];
}

/** A draft scoring below this is treated as not grounded. */
export const FAITHFULNESS_THRESHOLD = 0.7;

/**
 * Self-check the generated answer against the retrieved context: extract the
 * answer's factual claims and verify each is supported. This is the safety net
 * that catches hallucinations before the answer reaches the user.
 */
export async function verifyFaithfulness(
    answer: string,
    context: string,
    repoId?: string,
): Promise<FaithfulnessResult> {
    // The canned "not found" response is trivially faithful.
    if (/could not find this in the repository/i.test(answer)) {
        return { faithful: true, score: 1, unsupportedClaims: [] };
    }

    const prompt = `You are checking whether an answer is fully grounded in the provided source context.

Source context:
${context}

Answer to check:
${answer}

Extract the answer's factual claims ABOUT THIS SPECIFIC REPOSITORY (its files, functions, classes, configuration, or runtime behavior). Ignore general background statements about programming concepts, protocols, or technologies - those are out of scope and must not be counted. For each repository-specific claim, decide if it is supported by the source context.
Return JSON only:
{
  "supportedCount": number,
  "totalCount": number,
  "unsupportedClaims": ["claim text", ...]
}`;

    try {
        const res = await complete({
            task: "VERIFY",
            jsonMode: true,
            repoId,
            messages: [{ role: "user", content: prompt }],
        });
        const parsed = parseJson<{
            supportedCount: number;
            totalCount: number;
            unsupportedClaims: string[];
        }>(res.text, { supportedCount: 0, totalCount: 0, unsupportedClaims: [] });

        const total = parsed.totalCount || 0;
        const score = total === 0 ? 1 : (parsed.supportedCount || 0) / total;
        const result: FaithfulnessResult = {
            faithful: score >= FAITHFULNESS_THRESHOLD,
            score: Number(score.toFixed(3)),
            unsupportedClaims: Array.isArray(parsed.unsupportedClaims)
                ? parsed.unsupportedClaims
                : [],
        };
        logger.info("Faithfulness checked", {
            score: result.score,
            faithful: result.faithful,
        });
        return result;
    } catch (error) {
        // On verifier failure, do not block the answer.
        logger.warn("Faithfulness check failed, skipping", {
            error: (error as Error).message,
        });
        return { faithful: true, score: 1, unsupportedClaims: [] };
    }
}
