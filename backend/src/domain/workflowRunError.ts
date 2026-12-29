export class IdempotencyConflictError extends Error {
  readonly code = "IDEMPOTENCY_CONFLICT";

  constructor() {
    super("The idempotency key has already been used with different input");

    this.name = "IdempotencyConflictError";
  }
}
