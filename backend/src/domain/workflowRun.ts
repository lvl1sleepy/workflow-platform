export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonObject
  | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export interface SubmitWorkflowRunInput {
  workflowId: string;
  input: JsonObject;
  idempotencyKey: string | null;
}

export type WorkflowRunStatus =
  | "PENDING"
  | "RUNNING"
  | "RETRY_WAIT"
  | "SUCCEEDED"
  | "FAILED";
