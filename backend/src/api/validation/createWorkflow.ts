import type {
  CreateWorkflowInput,
  WorkflowStepInput,
  HttpStepConfig,
  HttpMethod,
} from "../../domain/workflow.js";

import { ValidationError } from "./validationError.js";

const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_ATTEMPTS = 10;
const MAX_WORKFLOW_STEPS = 50;
const MAX_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_URL_LENGTH = 2048;

function fail(field: string, message: string): never {
  throw new ValidationError([
    {
      field,
      message,
    },
  ]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function rejectUnknownFields(
  input: Record<string, unknown>,
  allowedFields: readonly string[],
  path: string,
): void {
  for (const field of Object.keys(input)) {
    if (!allowedFields.includes(field)) {
      const fieldPath = path ? `${path}.${field}` : field;

      fail(fieldPath, "Unknown field");
    }
  }
}

function parseString(
  value: unknown,
  path: string,
  minLength: number,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    fail(path, "Must be a string");
  }

  if (value.includes("\u0000")) {
    fail(path, "Must not contain null characters");
  }

  const normalized = value.trim();

  const length = Array.from(normalized).length;

  if (length < minLength || length > maxLength) {
    fail(path, `Must contain between ${minLength} and ${maxLength} characters`);
  }

  return normalized;
}

function parseHttpMethod(value: unknown, path: string): HttpMethod {
  switch (value) {
    case "GET":
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
      return value;

    default:
      return fail(path, "Unsupported HTTP method");
  }
}

function parseHttpUrl(value: unknown, path: string): string {
  const url = parseString(value, path, 1, MAX_URL_LENGTH);

  // Require an explicit HTTP or HTTPS scheme
  // followed by a non-empty authority.
  const authority = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1];

  if (!authority || /[\s\\\u0000-\u001f\u007f]/u.test(url)) {
    fail(path, "Must be an absolute HTTP or HTTPS URL");
  }

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(url);
  } catch {
    return fail(path, "Invalid URL");
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    fail(path, "Unsupported URL protocol");
  }

  if (!parsedUrl.hostname) {
    fail(path, "URL must contain a hostname");
  }

  if (parsedUrl.username || parsedUrl.password || authority.includes("@")) {
    fail(path, "URL must not contain credentials");
  }

  return url;
}

function parseHttpStepConfig(input: unknown, path: string): HttpStepConfig {
  if (!isRecord(input)) {
    fail(path, "Must be an object");
  }

  rejectUnknownFields(input, ["method", "url"], path);

  const method = parseHttpMethod(input.method, `${path}.method`);

  const url = parseHttpUrl(input.url, `${path}.url`);

  return {
    method,
    url,
  };
}

function parseWorkflowStep(input: unknown, index: number): WorkflowStepInput {
  const path = `steps.${index}`;

  if (!isRecord(input)) {
    fail(path, "Must be an object");
  }

  rejectUnknownFields(
    input,
    ["name", "stepType", "config", "maxAttempts"],
    path,
  );

  const name = parseString(input.name, `${path}.name`, 1, MAX_NAME_LENGTH);

  if (input.stepType !== "HTTP") {
    fail(`${path}.stepType`, "Unsupported step type");
  }

  const config = parseHttpStepConfig(input.config, `${path}.config`);

  const maxAttempts =
    input.maxAttempts === undefined ? DEFAULT_MAX_ATTEMPTS : input.maxAttempts;

  if (
    typeof maxAttempts !== "number" ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > MAX_ATTEMPTS
  ) {
    fail(
      `${path}.maxAttempts`,
      `Must be an integer between 1 and ${MAX_ATTEMPTS}`,
    );
  }

  return {
    name,
    stepType: input.stepType,
    config,
    maxAttempts,
  };
}

export function parseCreateWorkflowInput(input: unknown): CreateWorkflowInput {
  if (!isRecord(input)) {
    fail("body", "Must be an object");
  }

  rejectUnknownFields(input, ["name", "description", "steps"], "");

  const name = parseString(input.name, "name", 1, MAX_NAME_LENGTH);

  const description =
    input.description === undefined
      ? null
      : parseString(
          input.description,
          "description",
          0,
          MAX_DESCRIPTION_LENGTH,
        );

  if (!Array.isArray(input.steps)) {
    fail("steps", "Must be an array");
  }

  const steps: unknown[] = input.steps;

  if (steps.length < 1 || steps.length > MAX_WORKFLOW_STEPS) {
    fail("steps", `Must contain between 1 and ${MAX_WORKFLOW_STEPS} steps`);
  }

  const normalizedSteps = Array.from(steps, (step, index) =>
    parseWorkflowStep(step, index),
  );

  return {
    name,
    description,
    steps: normalizedSteps,
  };
}
