-- RAG upgrade: chunk metadata, ANN + full-text indexes, cost logging and eval tables.

-- 1. New metadata columns on RepoChunk.
ALTER TABLE "RepoChunk"
  ADD COLUMN "contextPrefix" TEXT,
  ADD COLUMN "filePath" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "language" TEXT,
  ADD COLUMN "symbolName" TEXT,
  ADD COLUMN "symbolKind" TEXT,
  ADD COLUMN "startLine" INTEGER,
  ADD COLUMN "endLine" INTEGER,
  ADD COLUMN "tokenCount" INTEGER,
  ADD COLUMN "contentTsv" tsvector;

-- 2. Btree indexes for repo-scoped lookups.
CREATE INDEX "RepoChunk_repoId_idx" ON "RepoChunk" ("repoId");
CREATE INDEX "RepoChunk_repoId_filePath_idx" ON "RepoChunk" ("repoId", "filePath");

-- 3. HNSW approximate-nearest-neighbour index for cosine vector search.
--    The previous schema had NO ANN index, so search was a full table scan.
CREATE INDEX "RepoChunk_embeddings_hnsw" ON "RepoChunk"
  USING hnsw ("embeddings" vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- 4. Full-text search index for the keyword half of hybrid retrieval.
CREATE INDEX "RepoChunk_contentTsv_gin" ON "RepoChunk" USING gin ("contentTsv");

CREATE OR REPLACE FUNCTION repochunk_tsv_update() RETURNS trigger AS $$
BEGIN
  NEW."contentTsv" := to_tsvector('english',
    coalesce(NEW."symbolName", '') || ' ' ||
    coalesce(NEW."filePath", '') || ' ' ||
    coalesce(NEW."content", ''));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS repochunk_tsv_trg ON "RepoChunk";
CREATE TRIGGER repochunk_tsv_trg
  BEFORE INSERT OR UPDATE ON "RepoChunk"
  FOR EACH ROW EXECUTE FUNCTION repochunk_tsv_update();

-- 5. LLM cost / token accounting.
CREATE TABLE "LlmCostLog" (
  "id" TEXT NOT NULL,
  "repoId" TEXT,
  "task" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "promptTokens" INTEGER NOT NULL DEFAULT 0,
  "cachedTokens" INTEGER NOT NULL DEFAULT 0,
  "completionTokens" INTEGER NOT NULL DEFAULT 0,
  "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "latencyMs" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LlmCostLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LlmCostLog_repoId_idx" ON "LlmCostLog" ("repoId");
CREATE INDEX "LlmCostLog_task_idx" ON "LlmCostLog" ("task");

-- 6. Evaluation harness tables.
CREATE TABLE "EvalSet" (
  "id" TEXT NOT NULL,
  "repoId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvalSet_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EvalSet_repoId_idx" ON "EvalSet" ("repoId");
ALTER TABLE "EvalSet" ADD CONSTRAINT "EvalSet_repoId_fkey"
  FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EvalQuestion" (
  "id" TEXT NOT NULL,
  "evalSetId" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "goldenAnswer" TEXT NOT NULL,
  "goldenFilePaths" TEXT[],
  "difficulty" TEXT NOT NULL DEFAULT 'medium',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvalQuestion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EvalQuestion_evalSetId_idx" ON "EvalQuestion" ("evalSetId");
ALTER TABLE "EvalQuestion" ADD CONSTRAINT "EvalQuestion_evalSetId_fkey"
  FOREIGN KEY ("evalSetId") REFERENCES "EvalSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EvalRun" (
  "id" TEXT NOT NULL,
  "evalSetId" TEXT NOT NULL,
  "repoId" TEXT NOT NULL,
  "faithfulness" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "answerCorrectness" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "contextPrecision" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "contextRecall" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "answerRelevancy" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "passRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "detail" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvalRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EvalRun_repoId_idx" ON "EvalRun" ("repoId");
CREATE INDEX "EvalRun_evalSetId_idx" ON "EvalRun" ("evalSetId");
ALTER TABLE "EvalRun" ADD CONSTRAINT "EvalRun_evalSetId_fkey"
  FOREIGN KEY ("evalSetId") REFERENCES "EvalSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
