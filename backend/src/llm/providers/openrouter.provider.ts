import OpenAI from "openai";
import { callWithRetry } from "../retry";
import { EmbeddingResult } from "./openai.provider";

const client = new OpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: "https://openrouter.ai/api/v1",
    defaultHeaders: {
        "HTTP-Referer": "https://repoai.local",
        "X-Title": "RepoAI",
    },
});

export const embedBatchOpenRouter = async (
    texts: string[],
    model: string,
): Promise<EmbeddingResult> => {
    const orModel = model.includes("/") ? model : "openai/" + model;
    const response = await callWithRetry(
        () =>
            client.embeddings.create({
                model: orModel,
                input: texts.map((t) => t.replace(/\n/g, " ")),
            }),
        "openrouter-embed:" + orModel,
    );
    return {
        embeddings: response.data.map((d) => d.embedding),
        promptTokens: response.usage?.prompt_tokens || 0,
    };
};
