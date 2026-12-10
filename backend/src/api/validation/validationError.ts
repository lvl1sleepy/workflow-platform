export interface ValidationIssue {
  field: string;
  message: string;
}

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR";

  constructor(public readonly details: ValidationIssue[]) {
    super("Request validation failed");

    this.name = "ValidationError";
  }
}
