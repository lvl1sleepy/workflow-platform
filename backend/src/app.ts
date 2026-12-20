import express from "express";
import healthRoutes from "./api/routes/healthRoutes.js";
import {
  createReadinessRouter,
  type DatabaseCheck,
} from "./api/routes/readinessRoutes.js";
import { createWorkflowRouter } from "./api/routes/workflowRoutes.js";

import type {
  CreateWorkflowOperation,
  GetWorkflowByIdOperation,
} from "./services/workflowService.js";
import { errorHandler } from "./api/middleware/errorHandler.js";
import { notFoundHandler } from "./api/middleware/notFoundHandler.js";

interface AppDependencies {
  checkDatabase: DatabaseCheck;
  createWorkflow: CreateWorkflowOperation;
  getWorkflowById: GetWorkflowByIdOperation;
}

export function createApp(dependencies: AppDependencies) {
  const app = express();

  app.use(express.json());

  app.use("/health", healthRoutes);

  app.use("/ready", createReadinessRouter(dependencies.checkDatabase));

  app.use(
    "/workflows",
    createWorkflowRouter({
      createWorkflow: dependencies.createWorkflow,
      getWorkflowById: dependencies.getWorkflowById,
    }),
  );

  app.use(notFoundHandler);

  app.use(errorHandler);

  return app;
}
