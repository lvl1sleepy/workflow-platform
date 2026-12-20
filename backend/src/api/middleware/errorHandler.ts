import type { ErrorRequestHandler } from "express";

import { ValidationError } from "../validation/validationError.js";

import { WorkflowNotFoundError } from "../../domain/workflowError.js";

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  req,
  res,
  next,
) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof ValidationError) {
    res.status(400).json({
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    });

    return;
  }

  if (error instanceof WorkflowNotFoundError) {
    res.status(404).json({
      error: {
        code: error.code,
        message: error.message,
      },
    });

    return;
  }

  if (typeof error === "object" && error !== null && "type" in error) {
    switch (error.type) {
      case "entity.parse.failed":
        res.status(400).json({
          error: {
            code: "INVALID_JSON",
            message: "Invalid JSON request body",
          },
        });
        return;

      case "entity.too.large":
        res.status(413).json({
          error: {
            code: "PAYLOAD_TOO_LARGE",
            message: "Request body is too large",
          },
        });
        return;

      case "encoding.unsupported":
      case "charset.unsupported":
        res.status(415).json({
          error: {
            code: "UNSUPPORTED_MEDIA_TYPE",
            message: "Unsupported request encoding or charset",
          },
        });
        return;
    }
  }

  console.error("Unexpected request error", {
    method: req.method,
    errorName: error instanceof Error ? error.name : "UnknownError",
  });

  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
    },
  });
};
