import fs from "fs/promises";
import { get_encoding } from "tiktoken";
import pLimit from "p-limit";
import {
    splitText,
    generateBatchEmbeddings,
    addChunksToRepo,
    generateRepoSummary,
} from "./index";
import { logger } from "../logger";
import { prisma } from "../prisma";
import { SavedFile } from "./index";
import { publisherConnection } from "../queueConfig";

interface ChunkData {
    text: string;
    filePath: string;
}

interface FileProcessResult {
    chunks: ChunkData[];
    summarySource: string | null;
    tokens: number;
    success: boolean;
}

/**
 * Process a single file: read content, split into chunks, and identify summary sources.
 */
async function processFile(file: SavedFile): Promise<FileProcessResult> {
    try {
        const rawContent = await fs.readFile(file.fullPath, "utf-8");
        const textChunks = splitText(rawContent);
        const enc = get_encoding("cl100k_base");

        let tokens = 0;
        const chunks: ChunkData[] = textChunks.map((chunkText) => {
            tokens += enc.encode(chunkText).length;
            return {
                text: chunkText,
                filePath: file.relativePath,
            };
        });
        enc.free();

        // Check if this file should be included in summary
        const lowerPath = file.relativePath.toLowerCase();
        let summarySource: string | null = null;
        if (
            lowerPath.includes("readme") ||
            lowerPath.endsWith("package.json") ||
            lowerPath.endsWith("pom.xml") ||
            lowerPath.includes("main.") ||
            lowerPath.includes("index.") ||
            lowerPath.includes("app.") ||
            lowerPath.includes("application.") ||
            lowerPath.includes("config.")
        ) {
            summarySource = `File: ${file.relativePath}\n\n${rawContent.slice(0, 4000)}`;
        }

        return { chunks, summarySource, tokens, success: true };
    } catch {
        return { chunks: [], summarySource: null, tokens: 0, success: false };
    }
}

export const processFilesForEmbedding = async (
    files: SavedFile[],
    jobId: string,
    repoId: string,
) => {
    logger.info("Starting streaming file processing", {
        jobId,
        totalFiles: files.length,
    });

    const CHUNK_BATCH_SIZE = 500; // Process 500 chunks at a time to avoid OOM
    const limit = pLimit(20);
    let processedFileCount = 0;
    let totalTokens = 0;
    let processedFiles = 0;
    let skippedFiles = 0;
    const summarySources: string[] = [];

    // Buffer to accumulate chunks before processing
    let chunkBuffer: ChunkData[] = [];
    let totalChunksSaved = 0;

    // Helper function to process and save a batch of chunks
    const processAndSaveBatch = async (
        chunks: ChunkData[],
        isFinal: boolean,
    ) => {
        if (chunks.length === 0) return;

        logger.info("Processing chunk batch", {
            jobId,
            batchSize: chunks.length,
            totalSavedSoFar: totalChunksSaved,
        });

        // Generate chunk texts with file paths
        const chunkTexts = chunks.map(
            (chunk) => `File: ${chunk.filePath}\n\n${chunk.text}`,
        );

        // Generate embeddings for this batch
        const embeddings = await generateBatchEmbeddings(chunkTexts, 200);

        // Prepare chunks with embeddings
        const chunksToSave = chunkTexts.map((text, index) => ({
            text,
            embedding: embeddings[index],
        }));

        // Save to database in smaller sub-batches
        const DB_BATCH_SIZE = 50;
        for (let i = 0; i < chunksToSave.length; i += DB_BATCH_SIZE) {
            const batch = chunksToSave.slice(i, i + DB_BATCH_SIZE);
            await addChunksToRepo(repoId, batch);
            totalChunksSaved += batch.length;

            logger.info("Batch saved", {
                jobId,
                chunksInBatch: batch.length,
                chunksSavedSoFar: totalChunksSaved,
            });
        }

        // Publish and persist progress
        if (isFinal) {
            // Persist 100% to database for reload persistence
            await prisma.job.update({
                where: { id: jobId },
                data: { progress: 100 },
            });
            publisherConnection.publish(
                "job-updates",
                JSON.stringify({
                    jobId,
                    type: "progress",
                    progress: 100,
                    phase: "embedding",
                    processedFiles: files.length,
                    totalFiles: files.length,
                    totalTokens,
                }),
            );
        }
    };

    // Phase 1 & 2 combined: Read files and process chunks in streaming fashion
    for (const file of files) {
        try {
            const result = await processFile(file);
            processedFileCount++;

            if (result.success) {
                chunkBuffer.push(...result.chunks);
                if (result.summarySource) {
                    summarySources.push(result.summarySource);
                }
                totalTokens += result.tokens;
                processedFiles++;
            } else {
                skippedFiles++;
            }

            // Process batch when buffer is full
            if (chunkBuffer.length >= CHUNK_BATCH_SIZE) {
                await processAndSaveBatch(chunkBuffer, false);
                chunkBuffer = []; // Clear buffer to free memory

                // Force garbage collection hint (V8 may honor this)
                if (global.gc) {
                    global.gc();
                }
            }

            // Publish and persist progress every 10 files
            if (
                processedFileCount % 10 === 0 ||
                processedFileCount === files.length
            ) {
                const progress = Math.round(
                    (processedFileCount / files.length) * 50,
                );
                // Persist to database for reload persistence
                await prisma.job.update({
                    where: { id: jobId },
                    data: { progress },
                });
                publisherConnection.publish(
                    "job-updates",
                    JSON.stringify({
                        jobId,
                        type: "progress",
                        progress,
                        phase: "reading",
                        processedFiles: processedFileCount,
                        totalFiles: files.length,
                    }),
                );
            }
        } catch (error) {
            logger.warn("Failed to process file", {
                jobId,
                file: file.relativePath,
                error,
            });
            skippedFiles++;
        }
    }

    // Process any remaining chunks in buffer
    if (chunkBuffer.length > 0) {
        await processAndSaveBatch(chunkBuffer, true);
        chunkBuffer = [];
    }

    logger.info("Streaming processing complete", {
        jobId,
        processedFiles,
        skippedFiles,
        totalChunksSaved,
        totalTokens,
    });

    return {
        summarySources,
        processedFiles,
        skippedFiles,
        totalTokens,
        totalChunksSaved,
    };
};

export const saveChunksInBatches = async (
    repoId: string,
    chunks: { text: string; embedding: number[] }[],
    jobId: string,
) => {
    if (chunks.length > 0) {
        const BATCH_SIZE = 50;
        const totalBatches = Math.ceil(chunks.length / BATCH_SIZE);

        logger.info("Starting batch save", {
            jobId,
            totalChunks: chunks.length,
            batchSize: BATCH_SIZE,
            totalBatches,
        });

        for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
            const batch = chunks.slice(i, i + BATCH_SIZE);
            await addChunksToRepo(repoId, batch);

            logger.info("Batch saved", {
                jobId,
                batchNumber: Math.floor(i / BATCH_SIZE) + 1,
                totalBatches,
                chunksInBatch: batch.length,
                chunksSavedSoFar: i + batch.length,
            });
        }
    } else {
        logger.warn("No chunks to save", { jobId });
    }
};

export const processRepoSummary = async (
    repoId: string,
    summarySources: string[],
    jobId: string,
) => {
    if (summarySources.length > 0) {
        logger.info("Generating repository summary", {
            jobId,
            sourceFiles: summarySources.length,
        });

        const summary = await generateRepoSummary(summarySources);
        if (summary) {
            logger.info(summary);
            const rr = JSON.parse(summary || "{}");
            await prisma.repo.update({
                where: { id: repoId },
                data: {
                    summary: rr.summary,
                    keywords: rr.keywords,
                },
            });
        }

        logger.info("Repository summary saved", { jobId });
    } else {
        logger.warn("No summary sources found", { jobId });
    }
};
