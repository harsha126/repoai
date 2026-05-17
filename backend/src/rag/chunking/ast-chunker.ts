import path from "path";
import { Parser, Language, Node } from "web-tree-sitter";
import { logger } from "../../logger";
import { splitText } from "../../utils";

export interface CodeChunk {
    content: string;
    filePath: string;
    language: string;
    symbolName: string | null;
    symbolKind: string | null;
    startLine: number;
    endLine: number;
}

/** Hard ceiling on chunk size (~1000 tokens). */
const MAX_CHARS = 4000;
/** Soft target - the packer flushes once a group passes this. */
const SOFT_CHARS = 2000;
const MAX_DEPTH = 2;

const EXT_TO_LANG: Record<string, string> = {
    ".ts": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".jsx": "javascript",
    ".py": "python",
    ".java": "java",
    ".go": "go",
    ".rs": "rust",
    ".rb": "ruby",
    ".php": "php",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".cc": "cpp",
    ".cxx": "cpp",
    ".hpp": "cpp",
    ".hh": "cpp",
    ".cs": "c_sharp",
};

/** Node types that name a meaningful code symbol. */
const SYMBOL_RE =
    /(function|method|class|interface|struct|enum|trait|impl|namespace|constructor|module|type_alias)/i;
/** Wrappers (export, decorators) to descend through to the real declaration. */
const UNWRAP_RE = /(export|decorated|labeled|public|ambient)/i;

let initPromise: Promise<void> | null = null;
const languageCache = new Map<string, Language>();

const wtsDir = (): string => path.dirname(require.resolve("web-tree-sitter"));

const grammarPath = (lang: string): string =>
    path.join(
        path.dirname(require.resolve("tree-sitter-wasms/package.json")),
        "out",
        `tree-sitter-${lang}.wasm`,
    );

async function getLanguage(lang: string): Promise<Language> {
    if (!initPromise) {
        initPromise = Parser.init({
            locateFile: (name: string) => path.join(wtsDir(), name),
        } as never);
    }
    await initPromise;

    let language = languageCache.get(lang);
    if (!language) {
        language = await Language.load(grammarPath(lang));
        languageCache.set(lang, language);
    }
    return language;
}

export const detectLanguage = (filePath: string): string | null =>
    EXT_TO_LANG[path.extname(filePath).toLowerCase()] || null;

const lineOf = (content: string, index: number): number =>
    content.slice(0, index).split("\n").length;

/** Line-window fallback for unsupported files or oversized leaf nodes. */
function fallbackChunks(
    filePath: string,
    content: string,
    language: string | null,
    lineOffset = 0,
): CodeChunk[] {
    const pieces = splitText(content, MAX_CHARS, 200);
    const chunks: CodeChunk[] = [];
    let consumed = 0;
    for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i];
        const startLine =
            lineOffset + content.slice(0, consumed).split("\n").length - 1;
        chunks.push({
            content: piece,
            filePath,
            language: language || "text",
            symbolName: null,
            symbolKind: null,
            startLine: Math.max(startLine, 1),
            endLine: Math.max(startLine, 1) + piece.split("\n").length - 1,
        });
        consumed += piece.length - (i < pieces.length - 1 ? 200 : 0);
    }
    return chunks;
}

const extractName = (node: Node): string | null => {
    const named = node.childForFieldName?.("name");
    if (named?.text) return named.text;
    for (const child of node.namedChildren) {
        if (child && /identifier/.test(child.type)) return child.text;
    }
    return null;
};

/** Descend through export/decorator wrappers to the real declaration. */
const unwrap = (node: Node): Node => {
    let current = node;
    while (
        UNWRAP_RE.test(current.type) &&
        current.namedChildren.length === 1 &&
        current.namedChildren[0]
    ) {
        current = current.namedChildren[0];
    }
    return current;
};

/** If a packed group of nodes is exactly one symbol, describe it. */
function describeGroup(nodes: Node[]): {
    name: string | null;
    kind: string | null;
} {
    const symbols = nodes
        .map(unwrap)
        .filter((n) => SYMBOL_RE.test(n.type));
    if (symbols.length === 1) {
        return { name: extractName(symbols[0]), kind: symbols[0].type };
    }
    return { name: null, kind: null };
}

/**
 * Greedily pack a list of sibling nodes into chunks no larger than MAX_CHARS.
 * Oversized nodes are recursively split by their children, or line-windowed at
 * the depth limit.
 */
function packNodes(
    nodes: Node[],
    content: string,
    filePath: string,
    language: string,
    depth: number,
): CodeChunk[] {
    const chunks: CodeChunk[] = [];
    let buffer: Node[] = [];

    const flush = () => {
        if (buffer.length === 0) return;
        const start = buffer[0].startIndex;
        const end = buffer[buffer.length - 1].endIndex;
        const slice = content.slice(start, end);
        if (slice.trim()) {
            const { name, kind } = describeGroup(buffer);
            chunks.push({
                content: slice,
                filePath,
                language,
                symbolName: name,
                symbolKind: kind,
                startLine: lineOf(content, start),
                endLine: lineOf(content, end),
            });
        }
        buffer = [];
    };

    for (const node of nodes) {
        const size = node.endIndex - node.startIndex;

        if (size > MAX_CHARS) {
            flush();
            const children = unwrap(node).namedChildren.filter(
                (c): c is Node => !!c,
            );
            if (depth < MAX_DEPTH && children.length > 1) {
                chunks.push(
                    ...packNodes(
                        children,
                        content,
                        filePath,
                        language,
                        depth + 1,
                    ),
                );
            } else {
                chunks.push(
                    ...fallbackChunks(
                        filePath,
                        content.slice(node.startIndex, node.endIndex),
                        language,
                        node.startPosition.row + 1,
                    ),
                );
            }
            continue;
        }

        if (
            buffer.length > 0 &&
            node.endIndex - buffer[0].startIndex > MAX_CHARS
        ) {
            flush();
        }
        buffer.push(node);

        // Flush at the soft target so chunks stay symbol-aligned.
        if (
            buffer[buffer.length - 1].endIndex - buffer[0].startIndex >=
            SOFT_CHARS
        ) {
            flush();
        }
    }
    flush();
    return chunks;
}

/**
 * Chunk a source file along syntactic boundaries (functions, classes, methods)
 * using tree-sitter. Adjacent small statements are packed together; oversized
 * definitions are split. Non-code or unparseable files fall back to line-window
 * chunking. Every chunk carries real start/end line numbers.
 */
export async function chunkFile(
    filePath: string,
    content: string,
): Promise<CodeChunk[]> {
    if (!content.trim()) return [];

    const language = detectLanguage(filePath);
    if (!language) return fallbackChunks(filePath, content, null);

    let root: Node | null = null;
    try {
        // getLanguage awaits Parser.init() - must complete before `new Parser()`.
        const grammar = await getLanguage(language);
        const parser = new Parser();
        parser.setLanguage(grammar);
        const tree = parser.parse(content);
        root = tree?.rootNode ?? null;
    } catch (error) {
        logger.warn("AST parse failed, using fallback chunking", {
            filePath,
            language,
            error: (error as Error).message,
        });
        return fallbackChunks(filePath, content, language);
    }

    if (!root) return fallbackChunks(filePath, content, language);

    const topLevel = root.namedChildren.filter((c): c is Node => !!c);
    const chunks = packNodes(topLevel, content, filePath, language, 0);

    if (chunks.length === 0) return fallbackChunks(filePath, content, language);
    return chunks.filter((c) => c.content.trim().length > 0);
}
