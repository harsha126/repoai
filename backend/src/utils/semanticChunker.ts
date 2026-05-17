import path from "path";
import { logger } from "../logger";

/**
 * Supported file extensions for AST-aware semantic chunking via code-chunk.
 * For all other file types, the caller should fall back to splitText().
 */
const SUPPORTED_EXTENSIONS = new Set([
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".py",
    ".pyi",
    ".rs",
    ".go",
    ".java",
]);

export interface SemanticChunk {
    /** The raw code text of the chunk */
    text: string;
    /** Contextualised text with scope/imports/entities prepended — ideal for embeddings */
    contextualizedText: string;
    /** Line range [start, end] within the original file */
    lineRange: [number, number];
}

/**
 * Check whether a file path is a language supported by code-chunk.
 */
export function isSupportedForSemanticChunking(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return SUPPORTED_EXTENSIONS.has(ext);
}

// Cache the dynamically-imported chunk function so we only resolve once.
let _chunkFn: ((filepath: string, code: string, options?: any) => Promise<any[]>) | null = null;

async function getChunkFn() {
    if (_chunkFn) return _chunkFn;

    try {
        // code-chunk is ESM-only — use dynamic import() which works in CJS on Node 14+
        const mod = await (Function('return import("code-chunk")')() as Promise<any>);
        _chunkFn = mod.chunk;
        return _chunkFn!;
    } catch (err) {
        logger.error("Failed to load code-chunk package", err);
        throw err;
    }
}

/**
 * Semantically chunk source code using AST-aware boundaries.
 *
 * Returns an array of SemanticChunk objects, or `null` if chunking fails
 * (so the caller can gracefully fall back to splitText).
 *
 * @param filePath  - File path (used for language detection, doesn't need to exist on disk)
 * @param code      - The raw source code string
 * @param maxChunkSize - Max bytes per chunk (default 1500)
 */
export async function chunkCodeSemantically(
    filePath: string,
    code: string,
    maxChunkSize = 1500,
): Promise<SemanticChunk[] | null> {
    try {
        const chunkFn = await getChunkFn();

        const chunks = await chunkFn(filePath, code, {
            maxChunkSize,
            contextMode: "full",
            siblingDetail: "signatures",
            overlapLines: 2,
        });

        const result: SemanticChunk[] = chunks.map((c: any) => ({
            text: c.text,
            contextualizedText: c.contextualizedText || c.text,
            lineRange: c.lineRange ?? [0, 0],
        }));

        logger.info("Semantic chunking succeeded", {
            filePath,
            chunksProduced: result.length,
        });

        return result;
    } catch (err) {
        logger.warn("Semantic chunking failed, will fall back to splitText", {
            filePath,
            error: (err as Error).message,
        });
        return null;
    }
}
