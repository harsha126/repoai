import { prisma } from "../prisma";
import { logger } from "../logger";
import { answerQuestion } from "../rag/pipeline";
import { generateGoldenSet } from "./generate-golden";
import { scoreAnswer, MetricScores } from "./metrics";

/** A question's mean metric score at/above this counts as a pass. */
const PASS_THRESHOLD = 0.7;

interface Args {
    repoId: string;
    size: number;
    regenerate: boolean;
}

const parseArgs = (): Args => {
    const argv = process.argv.slice(2);
    let repoId = "";
    let size = 15;
    let regenerate = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const [key, inlineVal] = arg.split("=");
        const next = () => inlineVal ?? argv[++i];
        if (key === "--repoId") repoId = next();
        else if (key === "--size") size = parseInt(next() || "15", 10);
        else if (key === "--regenerate") regenerate = true;
    }
    return { repoId, size, regenerate };
};

const mean = (nums: number[]): number =>
    nums.length === 0
        ? 0
        : Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(3));

const metricMean = (s: MetricScores): number =>
    mean([
        s.faithfulness,
        s.answerCorrectness,
        s.contextPrecision,
        s.contextRecall,
        s.answerRelevancy,
    ]);

async function main() {
    const { repoId, size, regenerate } = parseArgs();
    if (!repoId) {
        console.error("Usage: npm run eval -- --repoId <id> [--size N] [--regenerate]");
        process.exit(1);
    }

    const repo = await prisma.repo.findUnique({ where: { id: repoId } });
    if (!repo) {
        console.error(`Repo ${repoId} not found.`);
        process.exit(1);
    }

    // Find or create the golden eval set.
    let evalSet = await prisma.evalSet.findFirst({
        where: { repoId },
        orderBy: { createdAt: "desc" },
        include: { questions: true },
    });

    if (!evalSet || regenerate || evalSet.questions.length === 0) {
        console.log("Generating golden question set...");
        const { evalSetId } = await generateGoldenSet(repoId, size);
        evalSet = await prisma.evalSet.findUnique({
            where: { id: evalSetId },
            include: { questions: true },
        });
    }
    if (!evalSet) {
        console.error("Could not load an eval set.");
        process.exit(1);
    }

    console.log(
        `\nRunning evaluation: ${evalSet.questions.length} questions for repo ${repoId}\n`,
    );

    const perQuestion: {
        question: string;
        scores: MetricScores;
        meanScore: number;
        confidence: number;
        answer: string;
    }[] = [];

    for (const q of evalSet.questions) {
        const result = await answerQuestion(repoId, q.question, [], {
            useCache: false,
        });
        const contextText = result.contextChunks
            .map((c) => `${c.filePath}\n${c.content}`)
            .join("\n\n");
        const contextFilePaths = Array.from(
            new Set(result.contextChunks.map((c) => c.filePath)),
        );

        const scores = await scoreAnswer({
            question: q.question,
            answer: result.answer,
            goldenAnswer: q.goldenAnswer,
            contextText,
            contextFilePaths,
            goldenFilePaths: q.goldenFilePaths,
        });

        const meanScore = metricMean(scores);
        perQuestion.push({
            question: q.question,
            scores,
            meanScore,
            confidence: result.confidence,
            answer: result.answer,
        });
        console.log(
            `  [${meanScore >= PASS_THRESHOLD ? "PASS" : "FAIL"}] ${meanScore.toFixed(
                2,
            )}  ${q.question.slice(0, 70)}`,
        );
    }

    const aggregate = {
        faithfulness: mean(perQuestion.map((p) => p.scores.faithfulness)),
        answerCorrectness: mean(
            perQuestion.map((p) => p.scores.answerCorrectness),
        ),
        contextPrecision: mean(
            perQuestion.map((p) => p.scores.contextPrecision),
        ),
        contextRecall: mean(perQuestion.map((p) => p.scores.contextRecall)),
        answerRelevancy: mean(perQuestion.map((p) => p.scores.answerRelevancy)),
    };
    const passRate = mean(
        perQuestion.map((p) => (p.meanScore >= PASS_THRESHOLD ? 1 : 0)),
    );

    await prisma.evalRun.create({
        data: {
            evalSetId: evalSet.id,
            repoId,
            ...aggregate,
            passRate,
            detail: perQuestion as unknown as object,
        },
    });

    console.log("\n=== Evaluation Summary ===");
    console.log(`  Faithfulness      : ${aggregate.faithfulness}`);
    console.log(`  Answer correctness: ${aggregate.answerCorrectness}`);
    console.log(`  Context precision : ${aggregate.contextPrecision}`);
    console.log(`  Context recall    : ${aggregate.contextRecall}`);
    console.log(`  Answer relevancy  : ${aggregate.answerRelevancy}`);
    console.log(`  Pass rate         : ${(passRate * 100).toFixed(1)}%`);
    console.log("==========================\n");

    process.exit(0);
}

main().catch((error) => {
    logger.error("Evaluation run failed", error);
    process.exit(1);
});
