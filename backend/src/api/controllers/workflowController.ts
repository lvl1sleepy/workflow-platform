import type { RequestHandler } from "express";

import type { CreateWorkflowOperation } from "../../services/workflowService.js";
import { parseCreateWorkflowInput } from "../validation/createWorkflow.js";

export function createWorkflowController(
  createWorkflow: CreateWorkflowOperation,
): RequestHandler {
  return async (req, res) => {
    const body: unknown = req.body;

    const input = parseCreateWorkflowInput(body);

    const workflow = await createWorkflow(input);

    res.status(201).location(`/workflows/${workflow.id}`).json(workflow);
  };
}
