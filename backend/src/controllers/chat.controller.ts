import { Request, Response } from "express";
import { logger } from "../logger";
import { prisma } from "../prisma";
import { answerQuestion, ChatHistoryItem } from "../rag/pipeline";

/**
 * Answer a question about a repo using the full RAG pipeline:
 * classify -> hybrid retrieve + rerank -> cited answer -> faithfulness check.
 */
export const postMessage = async (req: Request, res: Response) => {
    const { repoId } = req.params;
    if (!repoId) {
        return res.status(400).json({ message: "Repo id is required" });
    }

    const { currentMessage, chatHistory } = req.body;
    if (!currentMessage || typeof currentMessage !== "string") {
        return res
            .status(400)
            .json({ message: "A message is required" });
    }

    const repo = await prisma.repo.findUnique({
        where: { id: repoId },
        select: { id: true },
    });
    if (!repo) {
        return res.status(404).json({ message: "Repository not found" });
    }

    try {
        const history: ChatHistoryItem[] = Array.isArray(chatHistory)
            ? chatHistory.filter(
                  (h) =>
                      h &&
                      typeof h.question === "string" &&
                      typeof h.answer === "string",
              )
            : [];

        const result = await answerQuestion(repoId, currentMessage, history);

        return res.json({
            answer: result.answer,
            citations: result.citations,
            confidence: result.confidence,
            faithfulness: result.faithfulness,
            intent: result.intent,
            sources: result.sources,
        });
    } catch (error) {
        logger.error("Failed to answer question", error, { repoId });
        return res
            .status(500)
            .json({ message: "Failed to generate an answer" });
    }
};
