export type StepType = "HTTP";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface HttpStepConfig {
  method: HttpMethod;
  url: string;
}

export interface WorkflowStepInput {
  name: string;
  stepType: StepType;
  config: HttpStepConfig;
  maxAttempts: number;
}

export interface CreateWorkflowInput {
  name: string;
  description: string | null;
  steps: WorkflowStepInput[];
}
