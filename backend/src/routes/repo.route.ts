import { Router } from "express";
import {
    getAllJobsForGivenUser,
    getJobStatus,
    ingestRepo,
    cancelJob,
    getRepoUsage,
} from "../controllers/repo.controller";
import { authenticateToken } from "../middleware/auth.middleware";

const repoRouter = Router();

repoRouter.post("/ingest", authenticateToken, ingestRepo);
repoRouter.get("/status/:id", authenticateToken, getJobStatus);
repoRouter.get("/job", authenticateToken, getAllJobsForGivenUser);
repoRouter.get("/:repoId/usage", authenticateToken, getRepoUsage);
repoRouter.post("/cancel/:id", authenticateToken, cancelJob);

export default repoRouter;
