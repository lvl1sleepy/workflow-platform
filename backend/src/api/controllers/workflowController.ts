import type { RequestHandler } from "express";

import type {
  CreateWorkflowOperation,
  GetWorkflowByIdOperation,
} from "../../services/workflowService.js";
import { parseCreateWorkflowInput } from "../validation/createWorkflow.js";
import { parseWorkflowId } from "../validation/workflowId.js";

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

export function createGetWorkflowController(
  getWorkflowById: GetWorkflowByIdOperation,
): RequestHandler {
  return async (req, res) => {
    const workflowId: unknown = req.params.workflowId;

    const validatedWorkflowId = parseWorkflowId(workflowId);

    const workflow = await getWorkflowById(validatedWorkflowId);

    res.status(200).json(workflow);
  };
}
