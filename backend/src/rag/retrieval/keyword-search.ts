import { prisma } from "../../prisma";
import { logger } from "../../logger";
import { ChunkResult } from "./types";

interface KeywordRow {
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
    keywordScore: number;
}

/**
 * Postgres full-text keyword search - the lexical half of hybrid retrieval.
 * Terms are OR-combined for recall; the reranker filters precision later.
 */
export async function keywordSearch(
    repoId: string,
    terms: string[],
    limit = 40,
): Promise<ChunkResult[]> {
    const cleaned = terms
        .map((t) => t.trim())
        .filter((t) => t.length > 1)
        .slice(0, 20);

    if (cleaned.length === 0) return [];

    // websearch_to_tsquery treats "or" as a disjunction operator.
    const query = cleaned.join(" or ");

    try {
        const rows = await prisma.$queryRawUnsafe<KeywordRow[]>(
            `
            SELECT
                rc.id, rc."repoId", rc.content, rc."contextPrefix", rc."filePath",
                rc.language, rc."symbolName", rc."symbolKind", rc."startLine", rc."endLine",
                ts_rank_cd(rc."contentTsv", q) AS "keywordScore"
            FROM "RepoChunk" rc, websearch_to_tsquery('english', $2) q
            WHERE rc."repoId" = $1 AND rc."contentTsv" @@ q
            ORDER BY "keywordScore" DESC
            LIMIT $3`,
            repoId,
            query,
            limit,
        );
        return rows;
    } catch (error) {
        logger.warn("Keyword search failed, returning no lexical results", {
            error: (error as Error).message,
        });
        return [];
    }
}
