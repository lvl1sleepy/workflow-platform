import { Router } from "express";

import type { CreateWorkflowOperation } from "../../services/workflowService.js";

import { createWorkflowController } from "../controllers/workflowController.js";

export function createWorkflowRouter(
  createWorkflow: CreateWorkflowOperation,
): Router {
  const router = Router();

  router.post("/", createWorkflowController(createWorkflow));

  return router;
}
