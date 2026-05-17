import { complete, parseJson } from "../../llm";
import { logger } from "../../logger";
import { ChunkResult } from "./types";

const BATCH = 25;
const SNIPPET_CHARS = 700;

interface ScoreItem {
    id: number;
    score: number;
}

const snippet = (chunk: ChunkResult): string => {
    const head = `${chunk.filePath}${
        chunk.symbolName ? ` :: ${chunk.symbolName}` : ""
    }`;
    const body = chunk.content.slice(0, SNIPPET_CHARS);
    return `${head}\n${body}`;
};

async function scoreBatch(
    question: string,
    batch: ChunkResult[],
    repoId?: string,
): Promise<Map<number, number>> {
    const candidates = batch
        .map((c, i) => `[${i}]\n${snippet(c)}`)
        .join("\n\n---\n\n");

    const prompt = `You are scoring how relevant each code snippet is for answering a developer's question about a codebase.

Question: "${question}"

Snippets:
${candidates}

For EACH snippet index, give an integer relevance score from 0 (irrelevant) to 10 (directly answers the question).
Respond with JSON only: { "scores": [ { "id": 0, "score": 7 }, ... ] }`;

    const res = await complete({
        task: "RERANK",
        jsonMode: true,
        repoId,
        messages: [{ role: "user", content: prompt }],
    });

    const parsed = parseJson<{ scores: ScoreItem[] }>(res.text, { scores: [] });
    const map = new Map<number, number>();
    for (const item of parsed.scores || []) {
        if (typeof item.id === "number" && typeof item.score === "number") {
            map.set(item.id, item.score);
        }
    }
    return map;
}

/**
 * LLM-based reranking. Re-scores fused candidates against the question with a
 * small model and returns the top N by relevance. This is the single highest-
 * ROI precision improvement in the pipeline.
 */
export async function rerankChunks(
    question: string,
    chunks: ChunkResult[],
    topN: number,
    repoId?: string,
): Promise<ChunkResult[]> {
    if (chunks.length === 0) return [];

    const batches: ChunkResult[][] = [];
    for (let i = 0; i < chunks.length; i += BATCH) {
        batches.push(chunks.slice(i, i + BATCH));
    }

    try {
        const scoreMaps = await Promise.all(
            batches.map((b) => scoreBatch(question, b, repoId)),
        );

        const scored: ChunkResult[] = [];
        batches.forEach((batch, bIdx) => {
            const scores = scoreMaps[bIdx];
            batch.forEach((chunk, i) => {
                scored.push({ ...chunk, rerankScore: scores.get(i) ?? 0 });
            });
        });

        scored.sort((a, b) => (b.rerankScore || 0) - (a.rerankScore || 0));
        logger.info("Reranking completed", {
            input: chunks.length,
            kept: Math.min(topN, scored.length),
            topScore: scored[0]?.rerankScore ?? 0,
        });
        return scored.slice(0, topN);
    } catch (error) {
        // On reranker failure, fall back to fusion order so the query still works.
        logger.warn("Reranking failed, falling back to fusion order", {
            error: (error as Error).message,
        });
        return chunks.slice(0, topN);
    }
}
