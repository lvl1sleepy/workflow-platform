import express from "express";
import healthRoutes from "./api/routes/healthRoutes.js";
import {
  createReadinessRouter,
  type DatabaseCheck,
} from "./api/routes/readinessRoutes.js";
import { createWorkflowRouter } from "./api/routes/workflowRoutes.js";

import type { CreateWorkflowOperation } from "./services/workflowService.js";
import { errorHandler } from "./api/middleware/errorHandler.js";
import { notFoundHandler } from "./api/middleware/notFoundHandler.js";

interface AppDependencies {
  checkDatabase: DatabaseCheck;

  createWorkflow: CreateWorkflowOperation;
}

export function createApp(dependencies: AppDependencies) {
  const app = express();

  app.use(express.json());

  app.use("/health", healthRoutes);

  app.use("/ready", createReadinessRouter(dependencies.checkDatabase));

  app.use("/workflows", createWorkflowRouter(dependencies.createWorkflow));

  app.use(notFoundHandler);

  app.use(errorHandler);

  return app;
}
