import type {
  CreateWorkflowInput,
  WorkflowStepInput,
} from "../domain/workflow.js";

export interface WorkflowRecord {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date;
}

export interface WorkflowStepRecord {
  id: string;
  workflowId: string;
  position: number;
  name: string;
  stepType: string;
  config: unknown;
  maxAttempts: number;
  createdAt: Date;
}

export type NewWorkflow = Pick<CreateWorkflowInput, "name" | "description">;

export type NewWorkflowStep = WorkflowStepInput & {
  position: number;
};
