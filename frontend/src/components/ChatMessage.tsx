import type { ChatMessage as Message } from "../store/useChatStore";
import MarkdownRenderer from "./MarkDownRenderer";

function ConfidenceBadge({ confidence }: { confidence: number }) {
    const tone =
        confidence >= 70
            ? "badge-success"
            : confidence >= 40
              ? "badge-warning"
              : "badge-error";
    return (
        <span className={`badge badge-sm ${tone}`}>
            confidence {confidence}%
        </span>
    );
}

export default function ChatMessage({ message }: { message: Message }) {
    const isUser = message.role === "user";
    const citations = message.citations ?? [];

    return (
        <div className={`chat ${isUser ? "chat-end" : "chat-start"}`}>
            <div className="chat-header flex items-center gap-2">
                {isUser ? "You" : "AI"}
                {!isUser &&
                    !message.isLoading &&
                    typeof message.confidence === "number" && (
                        <ConfidenceBadge confidence={message.confidence} />
                    )}
            </div>

            <div
                className={`chat-bubble ${
                    isUser ? "chat-bubble-neutral" : "bg-base-300"
                }`}
            >
                {message.isLoading && (
                    <span className="loading loading-dots loading-sm"></span>
                )}
                {!message.isLoading && (
                    <MarkdownRenderer answer={message.content} />
                )}

                {!message.isLoading && citations.length > 0 && (
                    <div className="mt-3 border-t border-base-content/10 pt-2">
                        <div className="text-xs font-semibold opacity-70 mb-1">
                            Sources
                        </div>
                        <ul className="flex flex-col gap-1">
                            {citations.map((c) => (
                                <li
                                    key={c.tag}
                                    className="text-xs font-mono opacity-80"
                                >
                                    <span className="badge badge-xs badge-outline mr-1">
                                        {c.tag}
                                    </span>
                                    {c.filePath}
                                    {c.startLine && c.endLine
                                        ? `:${c.startLine}-${c.endLine}`
                                        : ""}
                                    {c.symbolName ? ` (${c.symbolName})` : ""}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
        </div>
    );
}
