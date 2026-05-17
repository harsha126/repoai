import { ChunkResult } from "./retrieval/types";

export interface Citation {
    tag: string;
    filePath: string;
    startLine: number | null;
    endLine: number | null;
    symbolName: string | null;
}

export interface BuiltContext {
    context: string;
    citations: Citation[];
}

const lineRef = (chunk: ChunkResult): string => {
    if (chunk.startLine && chunk.endLine) {
        return `${chunk.filePath}:${chunk.startLine}-${chunk.endLine}`;
    }
    return chunk.filePath;
};

/**
 * Assemble retrieved chunks into a model-ready context string. Each chunk gets
 * a stable [C#] citation tag with its file path and line range so the answer
 * can cite exact sources. Chunks are grouped by file, files ordered by their
 * best-scoring chunk.
 */
export function buildContext(
    chunks: ChunkResult[],
    repoSummary: string | null,
): BuiltContext {
    const citations: Citation[] = [];

    const fileGroups = new Map<string, ChunkResult[]>();
    for (const chunk of chunks) {
        const list = fileGroups.get(chunk.filePath) || [];
        list.push(chunk);
        fileGroups.set(chunk.filePath, list);
    }

    const score = (c: ChunkResult): number =>
        c.rerankScore ?? c.fusedScore ?? c.vectorScore ?? 0;

    const orderedFiles = Array.from(fileGroups.entries()).sort(
        (a, b) =>
            Math.max(...b[1].map(score)) - Math.max(...a[1].map(score)),
    );

    let context = "";
    if (repoSummary) {
        context += `## Repository Overview\n${repoSummary}\n\n`;
    }
    context += `## Relevant Code\n\n`;

    let tagIndex = 1;
    for (const [filePath, groupChunks] of orderedFiles) {
        context += `### ${filePath}\n\n`;
        groupChunks.sort((a, b) => score(b) - score(a));

        for (const chunk of groupChunks) {
            const tag = `C${tagIndex++}`;
            citations.push({
                tag,
                filePath: chunk.filePath,
                startLine: chunk.startLine,
                endLine: chunk.endLine,
                symbolName: chunk.symbolName,
            });

            const header = `[${tag}] ${lineRef(chunk)}${
                chunk.symbolName ? ` (${chunk.symbolName})` : ""
            }`;
            const ctx = chunk.contextPrefix
                ? `${chunk.contextPrefix}\n`
                : "";
            context += `${header}\n${ctx}\`\`\`${chunk.language || ""}\n${
                chunk.content
            }\n\`\`\`\n\n`;
        }
    }

    return { context, citations };
}
