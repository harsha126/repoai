import { embed } from "../../llm";
import { logger } from "../../logger";
import { QueryClassification, expandQuery } from "../classifier";
import { vectorSearch } from "./vector-search";
import { keywordSearch } from "./keyword-search";
import { reciprocalRankFusion } from "./fusion";
import { rerankChunks } from "./rerank";
import { ChunkResult } from "./types";

export { ChunkResult } from "./types";

const POOL_PER_QUERY = 40;
const FUSION_KEEP = 50;
const TOP_N_SIMPLE = 8;
const TOP_N_COMPLEX = 12;

const STOPWORDS = new Set([
    "the", "and", "for", "how", "does", "what", "where", "this", "that",
    "with", "from", "into", "are", "was", "use", "used", "using", "can",
    "will", "your", "you", "all", "any", "its", "it's", "repo", "code",
]);

/** Pull likely search terms out of a query plus any classifier-detected symbols. */
const extractTerms = (query: string, symbols: string[]): string[] => {
    const fromQuery = query
        .split(/[^A-Za-z0-9_]+/)
        .map((w) => w.trim())
        .filter((w) => w.length > 2 && !STOPWORDS.has(w.toLowerCase()));
    return Array.from(new Set([...symbols, ...fromQuery]));
};

export interface RetrievalResult {
    chunks: ChunkResult[];
    candidateCount: number;
    topScore: number;
}

/**
 * Hybrid retrieval pipeline: vector + keyword search across the (optionally
 * expanded) query set, fused with Reciprocal Rank Fusion, then LLM-reranked to
 * the most relevant chunks. Replaces single-vector search + keyword fallback.
 */
export async function retrieveContext(
    repoId: string,
    question: string,
    classification: QueryClassification,
    repoSummary: string,
): Promise<RetrievalResult> {
    const queries = [classification.rewrittenQuery];
    if (classification.needsExpansion) {
        const expanded = await expandQuery(question, repoSummary, repoId);
        queries.push(...expanded);
    }
    const uniqueQueries = Array.from(new Set(queries.filter(Boolean)));

    logger.info("Retrieving context", {
        repoId,
        queryCount: uniqueQueries.length,
        complexity: classification.complexity,
    });

    const embeddings = await embed(uniqueQueries, repoId);

    const lists: ChunkResult[][] = [];
    await Promise.all(
        uniqueQueries.map(async (query, i) => {
            const terms = extractTerms(query, classification.targetSymbols);
            const [vec, kw] = await Promise.all([
                vectorSearch(repoId, embeddings[i], POOL_PER_QUERY),
                keywordSearch(repoId, terms, POOL_PER_QUERY),
            ]);
            lists.push(vec, kw);
        }),
    );

    const fused = reciprocalRankFusion(lists).slice(0, FUSION_KEEP);

    if (fused.length === 0) {
        return { chunks: [], candidateCount: 0, topScore: 0 };
    }

    const topN =
        classification.complexity === "COMPLEX" ? TOP_N_COMPLEX : TOP_N_SIMPLE;
    // Rerank against the history-aware rewritten query, not the raw question -
    // a follow-up like "give me the code" is meaningless to the reranker, but
    // its rewrite ("the LspWebSocketHandler implementation") is not.
    const reranked = await rerankChunks(
        classification.rewrittenQuery || question,
        fused,
        topN,
        repoId,
    );

    return {
        chunks: reranked,
        candidateCount: fused.length,
        topScore: reranked[0]?.rerankScore ?? 0,
    };
}
