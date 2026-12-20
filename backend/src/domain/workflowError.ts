export class WorkflowNotFoundError extends Error {
  readonly code = "WORKFLOW_NOT_FOUND";

  constructor(public readonly workflowId: string) {
    super("Workflow not found");

    this.name = "WorkflowNotFoundError";
  }
}
