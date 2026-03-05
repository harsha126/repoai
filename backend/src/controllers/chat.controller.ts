import { Request, Response } from "express";
import { logger } from "../logger";
import {
    askRepoAI,
    buildRepoContext,
    buildHierarchicalContext,
    detectComplexQuestion,
    expandQuery,
    formatChatHistory,
    generateEmbedding,
    isOverviewQuestion,
    RepoChunkResult,
    rewriteQuestion,
    searchMultiQuery,
    searchRepoChunks,
} from "../utils";
import { prisma } from "../prisma";

export const postMessage = async (req: Request, res: Response) => {
    const { repoId } = req.params;
    if (!repoId) {
        return res.status(400).json({ message: "Repo id is required" });
    }

    const { currentMessage, chatHistory } = req.body;
    if (!currentMessage) {
        return res
            .status(400)
            .json({ message: "At least one message is required" });
    }
    const repo = await prisma.repo.findUnique({
        where: { id: repoId },
        select: { summary: true, keywords: true },
    });
    if (isOverviewQuestion(currentMessage)) {
        return res.json({
            answer: repo?.summary ?? "Summary not available.",
        });
    }

    // Detect if this is a complex/generalized question
    const isComplex = detectComplexQuestion(currentMessage);
    logger.info("Question complexity detected", {
        isComplex,
        question: currentMessage,
    });

    let topkChucks: RepoChunkResult[] = [];

    if (isComplex) {
        // For complex questions, use multi-query expansion
        logger.info("Using multi-query expansion for complex question");

        const subQueries = await expandQuery(
            currentMessage,
            repo?.summary || "",
        );

        // Search with all sub-queries
        topkChucks = await searchMultiQuery(repoId, subQueries, 15);

        logger.info("Multi-query search completed", {
            subQueriesCount: subQueries.length,
            chunksRetrieved: topkChucks.length,
        });
    } else {
        // For simple questions, use enhanced single query
        const enhancedQuestion = await rewriteQuestion(
            currentMessage,
            repo?.summary || "",
        );

        console.log(enhancedQuestion);
        const queryEmbeddings = await generateEmbedding(
            enhancedQuestion || currentMessage,
        );
        topkChucks = await searchRepoChunks(repoId, queryEmbeddings, 15);

        logger.info("Single query search completed", {
            chunksRetrieved: topkChucks.length,
        });
    }

    // Fallback to keyword search if not enough results
    if (!topkChucks || topkChucks.length <= 3) {
        if (repo && repo.keywords) {
            const keywordChunks = await prisma.repoChunk.findMany({
                where: {
                    repoId,
                    OR: repo.keywords.map((keyword) => ({
                        content: {
                            contains: keyword,
                            mode: "insensitive",
                        },
                    })),
                },
            });

            const keyWordsEmbeddings = await generateEmbedding(
                keywordChunks.reduce((full: string, curr: any) => {
                    return full + curr.content + "\n";
                }, ""),
            );
            const keywordEmChunks = await searchRepoChunks(
                repoId,
                keyWordsEmbeddings,
                15,
            );

            topkChucks.push(...keywordEmChunks);
        }
    }

    // Use hierarchical context building for better organization
    const queryContext = buildHierarchicalContext(
        topkChucks,
        repo?.summary || null,
    );
    logger.debug("Hierarchical context built", {
        contextLength: queryContext.length,
    });

    const formattedChatHistory =
        chatHistory && chatHistory.length > 0
            ? formatChatHistory(chatHistory)
            : "No History yet";

    const aiRes = await askRepoAI(
        queryContext,
        formattedChatHistory,
        currentMessage, // Use original question, not enhanced
    );
    return res.json({
        answer: aiRes,
        sources: topkChucks.map((c) => ({
            similarity: c.similarity,
        })),
    });
};
