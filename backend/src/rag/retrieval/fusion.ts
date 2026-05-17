import { ChunkResult } from "./types";

/**
 * Reciprocal Rank Fusion. Merges several ranked result lists into one ordering
 * using score = Σ 1 / (k + rank). Robust because it depends only on rank, not
 * on each retriever's incomparable raw scores.
 */
export function reciprocalRankFusion(
    lists: ChunkResult[][],
    k = 60,
): ChunkResult[] {
    const merged = new Map<string, ChunkResult>();
    const fused = new Map<string, number>();

    for (const list of lists) {
        list.forEach((chunk, idx) => {
            const rank = idx + 1;
            fused.set(chunk.id, (fused.get(chunk.id) || 0) + 1 / (k + rank));

            const existing = merged.get(chunk.id);
            if (existing) {
                // Preserve any score either retriever produced.
                existing.vectorScore ??= chunk.vectorScore;
                existing.keywordScore ??= chunk.keywordScore;
            } else {
                merged.set(chunk.id, { ...chunk });
            }
        });
    }

    return Array.from(merged.values())
        .map((chunk) => ({ ...chunk, fusedScore: fused.get(chunk.id) || 0 }))
        .sort((a, b) => (b.fusedScore || 0) - (a.fusedScore || 0));
}
