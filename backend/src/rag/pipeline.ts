import { prisma } from "../prisma";
import { logger } from "../logger";
import { formatChatHistory } from "../utils";
import { classifyQuery } from "./classifier";
import { retrieveContext } from "./retrieval";
import { ChunkResult } from "./retrieval/types";
import { buildContext, Citation } from "./context";
import { generateAnswer } from "./answer";
import { verifyFaithfulness } from "./verify";
import { getCachedResponse, setCachedResponse } from "./cache";

/** Minimum reranker score (0-10) for the top chunk to attempt an answer. */
const CONFIDENCE_FLOOR = 3;

export const NOT_FOUND_MESSAGE =
    "I could not find this in the repository. Could you be more specific?";

export interface ChatHistoryItem {
    question: string;
    answer: string;
}

export interface PipelineResult {
    answer: string;
    citations: Citation[];
    confidence: number;
    faithfulness: number;
    intent: string;
    complexity: string;
    sources: {
        filePath: string;
        startLine: number | null;
        endLine: number | null;
        symbolName: string | null;
        score: number;
    }[];
    fromCache: boolean;
    contextChunks: ChunkResult[];
}

const toSources = (chunks: ChunkResult[]): PipelineResult["sources"] =>
    chunks.map((c) => ({
        filePath: c.filePath,
        startLine: c.startLine,
        endLine: c.endLine,
        symbolName: c.symbolName,
        score: Number((c.rerankScore ?? c.fusedScore ?? 0).toFixed(3)),
    }));

/**
 * End-to-end RAG: classify -> retrieve (hybrid + rerank) -> build cited context
 * -> generate (model routed by complexity) -> verify faithfulness. Shared by
 * the chat controller and the evaluation harness.
 */
export async function answerQuestion(
    repoId: string,
    question: string,
    chatHistory: ChatHistoryItem[] = [],
    opts: { useCache?: boolean } = {},
): Promise<PipelineResult> {
    const useCache = opts.useCache ?? true;

    if (useCache) {
        const cached = await getCachedResponse<PipelineResult>(
            repoId,
            question,
        );
        if (cached) {
            logger.info("Serving answer from cache", { repoId });
            return { ...cached, fromCache: true };
        }
    }

    const repo = await prisma.repo.findUnique({
        where: { id: repoId },
        select: { summary: true },
    });
    const repoSummary = repo?.summary || "";
    const history = formatChatHistory(chatHistory);

    const classification = await classifyQuery(
        question,
        repoSummary,
        history,
        repoId,
    );

    // Overview questions are answered straight from the stored summary.
    if (classification.intent === "OVERVIEW" && repoSummary) {
        const result: PipelineResult = {
            answer: repoSummary,
            citations: [],
            confidence: 90,
            faithfulness: 1,
            intent: classification.intent,
            complexity: classification.complexity,
            sources: [],
            fromCache: false,
            contextChunks: [],
        };
        if (useCache) await setCachedResponse(repoId, question, result);
        return result;
    }

    const retrieval = await retrieveContext(
        repoId,
        question,
        classification,
        repoSummary,
    );

    // Confidence floor - refuse rather than hallucinate on weak retrieval.
    if (
        retrieval.chunks.length === 0 ||
        retrieval.topScore < CONFIDENCE_FLOOR
    ) {
        logger.info("Below confidence floor, returning not-found", {
            repoId,
            topScore: retrieval.topScore,
        });
        const result: PipelineResult = {
            answer: NOT_FOUND_MESSAGE,
            citations: [],
            confidence: 20,
            faithfulness: 1,
            intent: classification.intent,
            complexity: classification.complexity,
            sources: toSources(retrieval.chunks),
            fromCache: false,
            contextChunks: retrieval.chunks,
        };
        if (useCache) await setCachedResponse(repoId, question, result);
        return result;
    }

    const { context, citations } = buildContext(
        retrieval.chunks,
        repoSummary,
    );

    let generated = await generateAnswer(
        question,
        context,
        history,
        classification,
        repoSummary,
        repoId,
    );
    let verdict = await verifyFaithfulness(generated.answer, context, repoId);

    // One stricter retry if the first draft is not grounded.
    if (!verdict.faithful) {
        logger.info("Answer failed faithfulness, regenerating strictly", {
            score: verdict.score,
        });
        generated = await generateAnswer(
            question,
            context,
            history,
            classification,
            repoSummary,
            repoId,
            true,
        );
        verdict = await verifyFaithfulness(generated.answer, context, repoId);
    }

    let answer = generated.answer;
    let confidence = generated.confidence;
    if (!verdict.faithful) {
        answer +=
            "\n\n> _Note: parts of this answer could not be fully verified against the repository._";
        confidence = Math.min(confidence, 40);
    }

    const result: PipelineResult = {
        answer,
        citations,
        confidence,
        faithfulness: verdict.score,
        intent: classification.intent,
        complexity: classification.complexity,
        sources: toSources(retrieval.chunks),
        fromCache: false,
        contextChunks: retrieval.chunks,
    };

    if (useCache) await setCachedResponse(repoId, question, result);
    return result;
}
