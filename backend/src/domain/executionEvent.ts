export type ExecutionEventTarget =
  | {
      eventType: "WORKFLOW_RUN_CREATED";
      stepRunId: null;
    }
  | {
      eventType: "STEP_RUN_STARTED";
      stepRunId: string;
    };

export type ExecutionEventType = ExecutionEventTarget["eventType"];
