import { Router } from "express";

import type {
  CreateWorkflowOperation,
  GetWorkflowByIdOperation,
} from "../../services/workflowService.js";

import {
  createGetWorkflowController,
  createWorkflowController,
} from "../controllers/workflowController.js";

interface WorkflowRouteDependencies {
  createWorkflow: CreateWorkflowOperation;
  getWorkflowById: GetWorkflowByIdOperation;
}

export function createWorkflowRouter(
  dependencies: WorkflowRouteDependencies,
): Router {
  const router = Router();

  router.post("/", createWorkflowController(dependencies.createWorkflow));

  router.get(
    "/:workflowId",
    createGetWorkflowController(dependencies.getWorkflowById),
  );

  return router;
}
