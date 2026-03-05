import IORedis from "ioredis";
import { Queue } from "bullmq";

const redisHost = process.env.REDIS_HOST || "localhost";
const redisPort = parseInt(process.env.REDIS_PORT || "6379", 10);

export const connection = new IORedis({
    host: redisHost,
    port: redisPort,
    maxRetriesPerRequest: null,
});

export const subscriberConnection = new IORedis({
    host: redisHost,
    port: redisPort,
    maxRetriesPerRequest: null,
});

export const publisherConnection = new IORedis({
    host: redisHost,
    port: redisPort,
    maxRetriesPerRequest: null,
});

export const jobQueue = new Queue("repo-processor", { connection });

export const STEPS = {
    FETCH_REPO: "FETCH_REPO",
    PROCESS_EMBEDDINGS: "PROCESS_EMBEDDINGS",
    CLEANUP: "CLEANUP",
};

export const STATUS = {
    PENDING: "PENDING",
    DOWNLOADING: "DOWNLOADING",
    DOWNLOADED: "DOWNLOADED",
    EMBEDDING: "EMBEDDING",
    EMBEDDED: "EMBEDDED",
    CLEANING: "CLEANING",
    COMPLETED: "COMPLETED",
    FAILED: "FAILED",
};
