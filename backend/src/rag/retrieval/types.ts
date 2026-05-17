/** A retrieved chunk with whatever scores the pipeline stage has assigned. */
export interface ChunkResult {
    id: string;
    repoId: string;
    content: string;
    contextPrefix: string | null;
    filePath: string;
    language: string | null;
    symbolName: string | null;
    symbolKind: string | null;
    startLine: number | null;
    endLine: number | null;
    /** Cosine similarity 0..1 from vector search. */
    vectorScore?: number;
    /** ts_rank_cd score from keyword search. */
    keywordScore?: number;
    /** Reciprocal Rank Fusion score across retrievers. */
    fusedScore?: number;
    /** 0..10 relevance score from the LLM reranker. */
    rerankScore?: number;
}
