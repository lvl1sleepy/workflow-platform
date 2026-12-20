import { ValidationError } from "./validationError.js";

const MAX_POSTGRES_BIGINT = 9223372036854775807n;

export function parseWorkflowId(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 19 ||
    !/^[1-9][0-9]*$/.test(value) ||
    BigInt(value) > MAX_POSTGRES_BIGINT
  ) {
    throw new ValidationError([
      {
        field: "workflowId",
        message: "Must be a positive PostgreSQL BIGINT ID",
      },
    ]);
  }

  return value;
}
