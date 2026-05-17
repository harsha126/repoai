import jwt from "jsonwebtoken";
import { User } from "../generated/prisma/client";
import { Response } from "express";
import unzipper from "unzipper";
import axios from "axios";
import fs from "fs";
import path from "path";
import os from "os";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { complete, parseJson } from "../llm";

export interface SavedFile {
    relativePath: string;
    fullPath: string;
}

export interface DownloadResult {
    tempDir: string;
    files: SavedFile[];
}

interface GitHubRepoInfo {
    owner: string;
    repo: string;
}

/** A chunk row ready to be inserted into RepoChunk. */
export interface ChunkInsert {
    content: string;
    embedding: number[];
    contextPrefix: string | null;
    filePath: string;
    language: string | null;
    symbolName: string | null;
    symbolKind: string | null;
    startLine: number | null;
    endLine: number | null;
    tokenCount: number | null;
}

// --- Auth ------------------------------------------------------------------

export const generateToken = (user: User, res: Response) => {
    logger.info("Generating JWT token", { userId: user.id });

    try {
        const token = jwt.sign(
            { id: user.id, name: user.name },
            process.env.JWT_SECRET!,
            { expiresIn: "7d" },
        );

        res.cookie("token", token, {
            httpOnly: true,
            maxAge: 60 * 60 * 1000 * 24 * 7,
            secure: process.env.NODE_ENV === "production",
            sameSite: "strict",
        });

        logger.info("JWT token generated and cookie set", { userId: user.id });
        return token;
    } catch (error) {
        logger.error("Failed to generate token", error, { userId: user.id });
        throw error;
    }
};

// --- GitHub repo download --------------------------------------------------

export function extractGitHubRepoInfo(url: string): GitHubRepoInfo {
    if (!url || typeof url !== "string") {
        throw new Error("Invalid URL provided");
    }

    const githubRegex = /github\.com[/:]([^/]+)\/([^/.]+)(?:\.git)?/;
    const match = url.trim().match(githubRegex);

    if (!match) {
        throw new Error("Not a valid GitHub repository URL");
    }

    const owner = match[1];
    const repo = match[2];
    if (!owner || !repo) {
        throw new Error("Could not extract owner or repository name");
    }

    logger.info("GitHub repo info extracted successfully", { owner, repo });
    return { owner, repo };
}

const isBinary = (filePath: string): boolean => {
    const ext = path.extname(filePath).toLowerCase();
    const binaryExtensions = [
        ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".svg", ".zip",
        ".tar", ".gz", ".7z", ".rar", ".exe", ".dll", ".so", ".bin", ".pdf",
        ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".mp3", ".mp4",
        ".avi", ".mov", ".wav", ".eot", ".ttf", ".woff", ".woff2",
    ];
    return binaryExtensions.includes(ext);
};

export { isBinary };

export async function downloadRepoToTemp(
    owner: string,
    repo: string,
    token: string,
): Promise<DownloadResult> {
    logger.info("Starting repository download", { owner, repo });

    const branches = ["main", "master", "develop"];
    const uniqueId = `${owner}-${repo}-${Date.now()}`;
    const tempDir = path.join(os.tmpdir(), "repo-dl", uniqueId);

    const headers: Record<string, string> = {
        Accept: "application/vnd.github.v3+json",
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    let lastError: any;

    for (const branch of branches) {
        try {
            const url = `https://api.github.com/repos/${owner}/${repo}/zipball/${branch}`;
            logger.info("Fetching repository from GitHub", { owner, repo, branch });

            const response = await axios({
                method: "get",
                url,
                responseType: "stream",
                headers,
            });

            const savedFiles: SavedFile[] = [];
            let binaryFilesSkipped = 0;

            await response.data
                .pipe(unzipper.Parse())
                .on("entry", async (entry: any) => {
                    const type = entry.type;
                    if (type === "File" && !isBinary(entry.path)) {
                        const fullPath = path.join(tempDir, entry.path);
                        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
                        entry.pipe(fs.createWriteStream(fullPath));
                        savedFiles.push({
                            relativePath: entry.path,
                            fullPath,
                        });
                    } else {
                        if (type === "File") binaryFilesSkipped++;
                        entry.autodrain();
                    }
                })
                .promise();

            logger.info("Repository download completed", {
                owner,
                repo,
                branch,
                filesExtracted: savedFiles.length,
                binaryFilesSkipped,
            });

            return { tempDir, files: savedFiles };
        } catch (error: any) {
            lastError = error;
            logger.warn("Failed to download with branch, trying next", {
                owner,
                repo,
                branch,
                error: error.message,
            });
        }
    }

    logger.error("Failed to download repository from all branches", lastError, {
        owner,
        repo,
    });
    throw new Error(
        `Failed to download ${owner}/${repo}. Tried branches: ${branches.join(", ")}`,
    );
}

// --- Vector / chunk storage ------------------------------------------------

export function formatVector(embedding: number[]): string {
    return `[${embedding.join(",")}]`;
}

/**
 * Bulk-insert chunks for a repo using a fully parameterized query (no string
 * concatenation of user/repo content - avoids SQL injection).
 */
export async function addChunksToRepo(
    repoId: string,
    chunks: ChunkInsert[],
): Promise<void> {
    if (chunks.length === 0) return;

    const COLS = 12;
    const params: unknown[] = [];
    const rows: string[] = [];

    chunks.forEach((chunk, i) => {
        const base = i * COLS;
        rows.push(
            `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, ` +
                `$${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, ` +
                `$${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}::vector, ` +
                `NOW(), NOW())`,
        );
        params.push(
            crypto.randomUUID(),
            repoId,
            chunk.content,
            chunk.contextPrefix,
            chunk.filePath,
            chunk.language,
            chunk.symbolName,
            chunk.symbolKind,
            chunk.startLine,
            chunk.endLine,
            chunk.tokenCount,
            formatVector(chunk.embedding),
        );
    });

    const query =
        `INSERT INTO "RepoChunk" ` +
        `("id", "repoId", "content", "contextPrefix", "filePath", "language", ` +
        `"symbolName", "symbolKind", "startLine", "endLine", "tokenCount", ` +
        `"embeddings", "createdAt", "updatedAt") VALUES ${rows.join(",")}`;

    await prisma.$executeRawUnsafe(query, ...params);

    logger.info("Chunks inserted", { repoId, chunkCount: chunks.length });
}

// --- Text chunking fallback ------------------------------------------------

/**
 * Naive character-window chunker. Used only for non-code / unsupported files
 * where AST-aware chunking does not apply.
 */
export function splitText(
    text: string,
    chunkSize = 1200,
    overlap = 200,
): string[] {
    const chunks: string[] = [];
    let start = 0;
    while (start < text.length) {
        const end = Math.min(start + chunkSize, text.length);
        chunks.push(text.slice(start, end));
        if (end === text.length) break;
        start += chunkSize - overlap;
    }
    return chunks;
}

// --- Repo summary ----------------------------------------------------------

export interface RepoSummary {
    summary: string;
    keywords: string[];
}

/**
 * Summarize a repository and extract keywords from its key files. Routed
 * through the SUMMARIZE task (a small, cheap model).
 */
export async function generateRepoSummary(
    texts: string[],
    repoId?: string,
): Promise<RepoSummary> {
    const prompt = `You are a senior software engineer.

Based ONLY on the following repository files, produce:
1. A concise technical summary covering: what this repository does, its main
   purpose, key technologies used, and who it is for.
2. An array of exactly 10 unique, relevant keywords (technologies, packages,
   languages, and design principles used).

Do NOT guess. If information is missing, say so in the summary.

Repository Content:
${texts.join("\n\n")}

Respond with JSON only, in this exact shape:
{ "summary": "...", "keywords": ["react", "java", "python"] }`;

    const res = await complete({
        task: "SUMMARIZE",
        jsonMode: true,
        repoId,
        system: "You summarize software repositories and extract keywords.",
        messages: [{ role: "user", content: prompt }],
    });

    const parsed = parseJson<RepoSummary>(res.text, {
        summary: "",
        keywords: [],
    });
    return {
        summary: parsed.summary || "",
        keywords: Array.isArray(parsed.keywords) ? parsed.keywords : [],
    };
}

// --- Chat history formatting ----------------------------------------------

export const formatChatHistory = (
    chatHistory: { question: string; answer: string }[] | undefined,
): string => {
    if (!chatHistory || chatHistory.length === 0) return "";

    return chatHistory
        .slice(-3)
        .map(
            (h, i) =>
                `Previous Question ${i + 1}:\n${h.question}\n\n` +
                `Previous Answer ${i + 1}:\n${h.answer}`,
        )
        .join("\n\n");
};
