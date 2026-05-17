import fs from "fs/promises";
import { get_encoding } from "tiktoken";
import {
    addChunksToRepo,
    generateRepoSummary,
    ChunkInsert,
    SavedFile,
} from "./index";
import { logger } from "../logger";
import { prisma } from "../prisma";
import { publisherConnection } from "../queueConfig";
import { env } from "../config/env";
import { embed } from "../llm";
import { chunkFile, CodeChunk } from "../rag/chunking/ast-chunker";
import { contextualizeFileChunks } from "../rag/chunking/contextualize";
import { invalidateRepoResponses } from "../rag/cache";

/** Chunks buffered before an embed+store flush, keeps memory bounded. */
const CHUNK_FLUSH_SIZE = 400;
/** Skip files larger than this (generated / minified / vendored). */
const MAX_FILE_BYTES = 1_500_000;
const DB_BATCH_SIZE = 50;

const SUMMARY_SOURCE_RE =
    /(^|\/)(readme|package\.json|pom\.xml|main\.|index\.|app\.|application\.|config\.)/i;

interface PreparedChunk {
    chunk: CodeChunk;
    contextPrefix: string | null;
    tokens: number;
}

interface ProcessResult {
    repoSummary: string;
    processedFiles: number;
    skippedFiles: number;
    totalTokens: number;
    totalChunksSaved: number;
}

/** Read the handful of files that best describe the repo, for summarization. */
async function gatherSummarySources(files: SavedFile[]): Promise<string[]> {
    const candidates = files
        .filter((f) => SUMMARY_SOURCE_RE.test(f.relativePath))
        .slice(0, 12);

    const texts: string[] = [];
    for (const file of candidates) {
        try {
            const content = await fs.readFile(file.fullPath, "utf-8");
            texts.push(
                `File: ${file.relativePath}\n\n${content.slice(0, 4000)}`,
            );
        } catch {
            /* unreadable file - skip */
        }
    }
    return texts;
}

/** Build the text actually embedded: context prefix + locator + raw code. */
const buildEmbedText = (prepared: PreparedChunk): string => {
    const { chunk, contextPrefix } = prepared;
    const locator = `File: ${chunk.filePath}${
        chunk.symbolName ? ` (${chunk.symbolName})` : ""
    }`;
    return [contextPrefix, locator, chunk.content]
        .filter(Boolean)
        .join("\n\n");
};

const publishProgress = async (
    jobId: string,
    progress: number,
    phase: string,
    meta: Record<string, unknown> = {},
) => {
    await prisma.job.update({
        where: { id: jobId },
        data: { progress },
    });
    await publisherConnection.publish(
        "job-updates",
        JSON.stringify({ jobId, type: "progress", progress, phase, ...meta }),
    );
};

/**
 * Full ingestion pipeline for a downloaded repo:
 *   1. summarize the repo (summary is needed to contextualize chunks)
 *   2. AST-chunk every file, contextualize, embed, and store - streaming so
 *      memory stays bounded for large repos.
 */
export const processFilesForEmbedding = async (
    files: SavedFile[],
    jobId: string,
    repoId: string,
): Promise<ProcessResult> => {
    logger.info("Starting ingestion", { jobId, totalFiles: files.length });

    // --- Phase 1: repo summary ---------------------------------------------
    const summarySources = await gatherSummarySources(files);
    let repoSummary = "";
    if (summarySources.length > 0) {
        const summary = await generateRepoSummary(summarySources, repoId);
        repoSummary = summary.summary;
        await prisma.repo.update({
            where: { id: repoId },
            data: { summary: summary.summary, keywords: summary.keywords },
        });
        logger.info("Repo summary generated", {
            jobId,
            keywords: summary.keywords.length,
        });
    } else {
        logger.warn("No summary source files found", { jobId });
    }
    await publishProgress(jobId, 5, "summarizing");

    // --- Phase 2: chunk + contextualize + embed + store --------------------
    const enc = get_encoding("cl100k_base");
    let buffer: PreparedChunk[] = [];
    let totalTokens = 0;
    let totalChunksSaved = 0;
    let processedFiles = 0;
    let skippedFiles = 0;

    const flush = async () => {
        if (buffer.length === 0) return;
        const batch = buffer;
        buffer = [];

        const embeddings = await embed(batch.map(buildEmbedText), repoId);
        const inserts: ChunkInsert[] = batch.map((prepared, i) => ({
            content: prepared.chunk.content,
            embedding: embeddings[i],
            contextPrefix: prepared.contextPrefix,
            filePath: prepared.chunk.filePath,
            language: prepared.chunk.language,
            symbolName: prepared.chunk.symbolName,
            symbolKind: prepared.chunk.symbolKind,
            startLine: prepared.chunk.startLine,
            endLine: prepared.chunk.endLine,
            tokenCount: prepared.tokens,
        }));

        for (let i = 0; i < inserts.length; i += DB_BATCH_SIZE) {
            await addChunksToRepo(repoId, inserts.slice(i, i + DB_BATCH_SIZE));
        }
        totalChunksSaved += inserts.length;
        if (global.gc) global.gc();
    };

    for (const file of files) {
        try {
            const stat = await fs.stat(file.fullPath);
            if (stat.size > MAX_FILE_BYTES) {
                skippedFiles++;
                continue;
            }

            const content = await fs.readFile(file.fullPath, "utf-8");
            if (!content.trim()) {
                skippedFiles++;
                continue;
            }

            const chunks = await chunkFile(file.relativePath, content);
            const prefixes = env.enableContextualChunks
                ? await contextualizeFileChunks(chunks, repoSummary)
                : chunks.map(() => "");

            chunks.forEach((chunk, i) => {
                const tokens = enc.encode(chunk.content).length;
                totalTokens += tokens;
                buffer.push({
                    chunk,
                    contextPrefix: prefixes[i] || null,
                    tokens,
                });
            });
            processedFiles++;

            if (buffer.length >= CHUNK_FLUSH_SIZE) await flush();
        } catch (error) {
            skippedFiles++;
            logger.warn("Failed to process file", {
                jobId,
                file: file.relativePath,
                error: (error as Error).message,
            });
        }

        if (
            (processedFiles + skippedFiles) % 10 === 0 ||
            processedFiles + skippedFiles === files.length
        ) {
            const done = processedFiles + skippedFiles;
            const progress = 5 + Math.round((done / files.length) * 90);
            await publishProgress(jobId, progress, "embedding", {
                processedFiles: done,
                totalFiles: files.length,
            });
        }
    }

    await flush();
    enc.free();

    await prisma.repo.update({
        where: { id: repoId },
        data: { tokenCount: totalTokens },
    });
    await invalidateRepoResponses(repoId);
    await publishProgress(jobId, 100, "embedding", {
        processedFiles: files.length,
        totalFiles: files.length,
        totalTokens,
    });

    logger.info("Ingestion complete", {
        jobId,
        processedFiles,
        skippedFiles,
        totalChunksSaved,
        totalTokens,
    });

    return {
        repoSummary,
        processedFiles,
        skippedFiles,
        totalTokens,
        totalChunksSaved,
    };
};
