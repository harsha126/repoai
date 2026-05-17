import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { formatVector } from "../../utils";
import { ChunkResult } from "./types";

interface VectorRow {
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
    vectorScore: number;
}

const SELECT = `
    SELECT
        rc.id, rc."repoId", rc.content, rc."contextPrefix", rc."filePath",
        rc.language, rc."symbolName", rc."symbolKind", rc."startLine", rc."endLine",
        1 - (rc.embeddings <=> $1::vector) AS "vectorScore"
    FROM "RepoChunk" rc
    WHERE rc."repoId" = $2 AND rc.embeddings IS NOT NULL
    ORDER BY rc.embeddings <=> $1::vector
    LIMIT $3`;

/**
 * Cosine-similarity vector search over a repo's chunks. Uses the HNSW index;
 * raises hnsw.ef_search for better recall. No hard similarity threshold - the
 * reranker downstream decides relevance.
 */
export async function vectorSearch(
    repoId: string,
    queryEmbedding: number[],
    limit = 40,
): Promise<ChunkResult[]> {
    const vec = formatVector(queryEmbedding);

    try {
        const rows = await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SET LOCAL hnsw.ef_search = 100");
            return tx.$queryRawUnsafe<VectorRow[]>(SELECT, vec, repoId, limit);
        });
        return rows;
    } catch (error) {
        // ef_search GUC may be unavailable on some setups - retry plainly.
        logger.warn("Vector search transaction failed, retrying without tuning", {
            error: (error as Error).message,
        });
        return prisma.$queryRawUnsafe<VectorRow[]>(SELECT, vec, repoId, limit);
    }
}
