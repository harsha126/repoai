import pLimit from "p-limit";
import { prisma } from "../prisma";
import { logger } from "../logger";
import { complete, parseJson } from "../llm";

interface SampledChunk {
    id: string;
    content: string;
    filePath: string;
    symbolName: string | null;
}

interface GoldenQA {
    question: string;
    answer: string;
    difficulty: "easy" | "medium" | "hard";
}

/** Sample chunks spread across distinct files for question variety. */
async function sampleChunks(
    repoId: string,
    size: number,
): Promise<SampledChunk[]> {
    const rows = await prisma.$queryRawUnsafe<SampledChunk[]>(
        `SELECT id, content, "filePath", "symbolName"
         FROM "RepoChunk"
         WHERE "repoId" = $1 AND length(content) > 150
         ORDER BY random()
         LIMIT $2`,
        repoId,
        size * 4,
    );

    const perFile = new Map<string, SampledChunk>();
    for (const row of rows) {
        if (!perFile.has(row.filePath)) perFile.set(row.filePath, row);
    }
    const diverse = Array.from(perFile.values());
    return (diverse.length >= size ? diverse : rows).slice(0, size);
}

async function makeQuestion(chunk: SampledChunk): Promise<GoldenQA | null> {
    const prompt = `Here is a code chunk from file "${chunk.filePath}".

\`\`\`
${chunk.content.slice(0, 2500)}
\`\`\`

Write ONE realistic question a developer would ask about this codebase that this
chunk answers, plus a correct, concise answer grounded only in the chunk.
Return JSON only: { "question": "...", "answer": "...", "difficulty": "easy|medium|hard" }`;

    try {
        const res = await complete({
            task: "EVAL",
            jsonMode: true,
            messages: [{ role: "user", content: prompt }],
        });
        const qa = parseJson<GoldenQA>(res.text, {
            question: "",
            answer: "",
            difficulty: "medium",
        });
        if (!qa.question || !qa.answer) return null;
        return {
            question: qa.question,
            answer: qa.answer,
            difficulty: ["easy", "medium", "hard"].includes(qa.difficulty)
                ? qa.difficulty
                : "medium",
        };
    } catch (error) {
        logger.warn("Failed to generate a golden question", {
            error: (error as Error).message,
        });
        return null;
    }
}

/**
 * Generate a golden question set for a repo by sampling representative chunks
 * and asking the eval model to author grounded Q&A. Persists an EvalSet.
 */
export async function generateGoldenSet(
    repoId: string,
    size = 15,
): Promise<{ evalSetId: string; count: number }> {
    logger.info("Generating golden eval set", { repoId, size });

    const chunks = await sampleChunks(repoId, size);
    if (chunks.length === 0) {
        throw new Error(
            "No chunks found for this repo - ingest it before generating an eval set.",
        );
    }

    const limit = pLimit(5);
    const generated = await Promise.all(
        chunks.map((chunk) =>
            limit(async () => ({
                chunk,
                qa: await makeQuestion(chunk),
            })),
        ),
    );

    const questions = generated.filter(
        (g): g is { chunk: SampledChunk; qa: GoldenQA } => g.qa !== null,
    );
    if (questions.length === 0) {
        throw new Error("Failed to generate any golden questions.");
    }

    const evalSet = await prisma.evalSet.create({
        data: {
            repoId,
            questions: {
                create: questions.map(({ chunk, qa }) => ({
                    question: qa.question,
                    goldenAnswer: qa.answer,
                    goldenFilePaths: [chunk.filePath],
                    difficulty: qa.difficulty,
                })),
            },
        },
    });

    logger.info("Golden eval set created", {
        repoId,
        evalSetId: evalSet.id,
        count: questions.length,
    });
    return { evalSetId: evalSet.id, count: questions.length };
}
