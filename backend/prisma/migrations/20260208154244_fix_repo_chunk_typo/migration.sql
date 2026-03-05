/*
  Warnings:

  - You are about to drop the `RepoChunck` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "RepoChunck" DROP CONSTRAINT "RepoChunck_repoId_fkey";

-- DropTable
DROP TABLE "RepoChunck";

-- CreateTable
CREATE TABLE "RepoChunk" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "embeddings" vector(1536),
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepoChunk_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "RepoChunk" ADD CONSTRAINT "RepoChunk_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
