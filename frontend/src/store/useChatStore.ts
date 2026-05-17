import toast from "react-hot-toast";
import { create } from "zustand";
import { axiosInstance } from "../lib/axios";

const randomId = (): string => {
    if (typeof crypto !== "undefined" && typeof (crypto as any).randomUUID === "function") {
        return (crypto as any).randomUUID() as string;
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
};

export type Role = "user" | "ai";

export interface Citation {
    tag: string;
    filePath: string;
    startLine: number | null;
    endLine: number | null;
    symbolName: string | null;
}

export interface AnswerMeta {
    citations?: Citation[];
    confidence?: number;
}

export interface ChatMessage {
    id: string;
    role: Role;
    content: string;
    isLoading?: boolean;
    citations?: Citation[];
    confidence?: number;
}

export interface ChatState {
    chats: Record<string, ChatMessage[]>;
    messages: ChatMessage[];
    isSending: boolean;
    currentRepo: string | null;
    setCurrentRepo: (repoId: string) => void;
    addUserMessage: (content: string) => void;
    addAIMessage: (content: string) => void;
    setAILoading: () => void;
    replaceLastAIMessage: (content: string, meta?: AnswerMeta) => void;
    clearChat: () => void;
}

export const useChatStore = create<ChatState>((set, get) => ({
    chats: {},
    isSending: false,
    currentRepo: null,
    messages: [],

    setCurrentRepo: (repoId) => {
        const { chats } = get();
        set({
            currentRepo: repoId,
            messages: chats[repoId] || [],
        });
    },

    addUserMessage: async (content) => {
        const { currentRepo, chats } = get();
        if (!currentRepo) return;

        set({ isSending: true });
        try {
            const newMessage: ChatMessage = {
                id: randomId(),
                role: "user",
                content,
            };
            const updatedRepoChats = [
                ...(chats[currentRepo] || []),
                newMessage,
            ];

            set({
                chats: { ...chats, [currentRepo]: updatedRepoChats },
                messages: updatedRepoChats,
            });
        } catch (err) {
            toast.error("Error while sending message");
        } finally {
            set({ isSending: false });
        }
    },

    setAILoading: () => {
        const { currentRepo, chats } = get();
        if (!currentRepo) return;

        const loadingMessage: ChatMessage = {
            id: randomId(),
            role: "ai",
            content: "Thinking...",
            isLoading: true,
        };
        const updatedRepoChats = [
            ...(chats[currentRepo] || []),
            loadingMessage,
        ];

        set({
            chats: { ...chats, [currentRepo]: updatedRepoChats },
            messages: updatedRepoChats,
        });
    },

    replaceLastAIMessage: (content, meta) => {
        const { currentRepo, chats } = get();
        if (!currentRepo) return;

        const currentChats = chats[currentRepo] || [];
        const updatedRepoChats = currentChats.map((m, i) =>
            i === currentChats.length - 1
                ? {
                      ...m,
                      content,
                      isLoading: false,
                      citations: meta?.citations,
                      confidence: meta?.confidence,
                  }
                : m
        );

        set({
            chats: { ...chats, [currentRepo]: updatedRepoChats },
            messages: updatedRepoChats,
            isSending: false,
        });
    },

    addAIMessage: async (content) => {
        const { currentRepo, chats } = get();
        if (!currentRepo) return;
        // Drop the last two entries: the current question and the in-flight
        // "Thinking..." placeholder. Only completed prior turns are history.
        const priorMessages = (chats[currentRepo] || []).slice(0, -2);
        const chatHistoryForBackend = [];
        for (let i = 0; i + 1 < priorMessages.length; i += 2) {
            if (
                priorMessages[i].role === "user" &&
                priorMessages[i + 1].role === "ai"
            ) {
                chatHistoryForBackend.push({
                    question: priorMessages[i].content,
                    answer: priorMessages[i + 1].content,
                });
            }
        }

        const res = await axiosInstance.post("/chat/message/" + currentRepo, {
            currentMessage: content,
            chatHistory: chatHistoryForBackend,
        });

        const { answer, citations, confidence } = res.data;

        get().replaceLastAIMessage(answer, { citations, confidence });
    },

    clearChat: () => {
        const { currentRepo, chats } = get();
        if (!currentRepo) return;

        set({
            chats: { ...chats, [currentRepo]: [] },
            messages: [],
            isSending: false,
        });
    },
}));
