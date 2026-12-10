import { describe, it, expect } from "vitest";

import { parseCreateWorkflowInput } from "../src/api/validation/createWorkflow.js";

import { ValidationError } from "../src/api/validation/validationError.js";

function createValidConfig(overrides: Record<string, unknown> = {}) {
  return {
    method: "POST",
    url: "https://example.com/payments",
    ...overrides,
  };
}

function createValidStep(overrides: Record<string, unknown> = {}) {
  return {
    name: "Process Payment",
    stepType: "HTTP",
    config: createValidConfig(),
    maxAttempts: 3,
    ...overrides,
  };
}

function createValidInput(overrides: Record<string, unknown> = {}) {
  return {
    name: "Order Processing",
    description: "Processes customer orders",
    steps: [createValidStep()],
    ...overrides,
  };
}

function withStep(overrides: Record<string, unknown>) {
  return createValidInput({
    steps: [createValidStep(overrides)],
  });
}

function withConfig(overrides: Record<string, unknown>) {
  return withStep({
    config: createValidConfig(overrides),
  });
}

function withoutField(
  input: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
  const result = { ...input };

  delete result[field];

  return result;
}

function expectValidationError(input: unknown, expectedField: string): void {
  try {
    parseCreateWorkflowInput(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);

    if (!(error instanceof ValidationError)) {
      throw error;
    }

    expect(error.code).toBe("VALIDATION_ERROR");

    expect(error.message).toBe("Request validation failed");

    expect(error.details).toHaveLength(1);

    expect(error.details[0]).toMatchObject({
      field: expectedField,
      message: expect.any(String),
    });

    return;
  }

  throw new Error(`Expected validation to fail for field: ${expectedField}`);
}

describe("Create workflow validation - valid input", () => {
  it("accepts a valid workflow input", () => {
    const input = createValidInput();

    const result = parseCreateWorkflowInput(input);

    expect(result).toEqual(input);
  });

  it("defaults an omitted description to null", () => {
    const input = withoutField(createValidInput(), "description");

    const result = parseCreateWorkflowInput(input);

    expect(result.description).toBeNull();
  });

  it("defaults omitted maxAttempts to 3", () => {
    const step = withoutField(createValidStep(), "maxAttempts");

    const input = createValidInput({
      steps: [step],
    });

    const result = parseCreateWorkflowInput(input);

    expect(result.steps[0]?.maxAttempts).toBe(3);
  });

  it("trims workflow names, descriptions, step names and URLs", () => {
    const input = createValidInput({
      name: "  Order Processing  ",
      description: "  Processes orders  ",
      steps: [
        createValidStep({
          name: "  Process Payment  ",
          config: createValidConfig({
            url: "  https://example.com/payments  ",
          }),
        }),
      ],
    });

    const result = parseCreateWorkflowInput(input);

    expect(result).toEqual({
      name: "Order Processing",
      description: "Processes orders",
      steps: [
        {
          name: "Process Payment",
          stepType: "HTTP",
          maxAttempts: 3,
          config: {
            method: "POST",
            url: "https://example.com/payments",
          },
        },
      ],
    });
  });

  it("does not mutate the original input", () => {
    const config = createValidConfig({
      url: "  https://example.com/payments  ",
    });

    const step = createValidStep({
      name: "  Process Payment  ",
      config,
    });

    const input = createValidInput({
      name: "  Order Processing  ",
      steps: [step],
    });

    const original = structuredClone(input);

    const result = parseCreateWorkflowInput(input);

    expect(input).toEqual(original);

    expect(result).not.toBe(input);
    expect(result.steps).not.toBe(input.steps);
    expect(result.steps[0]).not.toBe(step);
    expect(result.steps[0]?.config).not.toBe(config);

    expect(result.name).toBe("Order Processing");

    expect(result.steps[0]?.name).toBe("Process Payment");
  });

  it("accepts the maximum allowed attempts", () => {
    const input = withStep({
      maxAttempts: 10,
    });

    const result = parseCreateWorkflowInput(input);

    expect(result.steps[0]?.maxAttempts).toBe(10);
  });

  it("accepts a workflow containing 50 steps", () => {
    const steps = Array.from({ length: 50 }, (_, index) =>
      createValidStep({
        name: `Step ${index + 1}`,
      }),
    );

    const input = createValidInput({ steps });

    const result = parseCreateWorkflowInput(input);

    expect(result.steps).toHaveLength(50);

    expect(result.steps[0]?.name).toBe("Step 1");
    expect(result.steps[49]?.name).toBe("Step 50");
  });
});

describe("Create workflow validation - workflow fields", () => {
  it.each([
    {
      name: "null request body",
      input: null,
      field: "body",
    },
    {
      name: "array request body",
      input: [],
      field: "body",
    },
    {
      name: "primitive request body",
      input: 123,
      field: "body",
    },
    {
      name: "Date object as request body",
      input: new Date(),
      field: "body",
    },
    {
      name: "missing workflow name",
      input: withoutField(createValidInput(), "name"),
      field: "name",
    },
    {
      name: "non-string workflow name",
      input: createValidInput({
        name: 123,
      }),
      field: "name",
    },
    {
      name: "blank workflow name",
      input: createValidInput({
        name: "   ",
      }),
      field: "name",
    },
    {
      name: "workflow name exceeding 200 characters",
      input: createValidInput({
        name: "a".repeat(201),
      }),
      field: "name",
    },
    {
      name: "non-string description",
      input: createValidInput({
        description: 123,
      }),
      field: "description",
    },
    {
      name: "explicit null description",
      input: createValidInput({
        description: null,
      }),
      field: "description",
    },
    {
      name: "description exceeding 2000 characters",
      input: createValidInput({
        description: "a".repeat(2001),
      }),
      field: "description",
    },
    {
      name: "unknown workflow field",
      input: createValidInput({
        createdAt: "2026-12-06",
      }),
      field: "createdAt",
    },
    {
      name: "missing steps",
      input: withoutField(createValidInput(), "steps"),
      field: "steps",
    },
    {
      name: "non-array steps",
      input: createValidInput({
        steps: "invalid",
      }),
      field: "steps",
    },
    {
      name: "empty steps array",
      input: createValidInput({
        steps: [],
      }),
      field: "steps",
    },
    {
      name: "more than 50 workflow steps",
      input: createValidInput({
        steps: Array.from({ length: 51 }, () => createValidStep()),
      }),
      field: "steps",
    },
  ])("rejects $name", ({ input, field }) => {
    expectValidationError(input, field);
  });
});

describe("Create workflow validation - step fields", () => {
  it.each([
    {
      name: "null step",
      input: createValidInput({
        steps: [null],
      }),
      field: "steps.0",
    },
    {
      name: "array as a step",
      input: createValidInput({
        steps: [[]],
      }),
      field: "steps.0",
    },
    {
      name: "missing step name",
      input: createValidInput({
        steps: [withoutField(createValidStep(), "name")],
      }),
      field: "steps.0.name",
    },
    {
      name: "non-string step name",
      input: withStep({
        name: 123,
      }),
      field: "steps.0.name",
    },
    {
      name: "blank step name",
      input: withStep({
        name: "   ",
      }),
      field: "steps.0.name",
    },
    {
      name: "step name exceeding 200 characters",
      input: withStep({
        name: "a".repeat(201),
      }),
      field: "steps.0.name",
    },
    {
      name: "unsupported step type",
      input: withStep({
        stepType: "EMAIL",
      }),
      field: "steps.0.stepType",
    },
    {
      name: "unknown step field",
      input: withStep({
        position: 100,
      }),
      field: "steps.0.position",
    },
    {
      name: "zero attempts",
      input: withStep({
        maxAttempts: 0,
      }),
      field: "steps.0.maxAttempts",
    },
    {
      name: "negative attempts",
      input: withStep({
        maxAttempts: -1,
      }),
      field: "steps.0.maxAttempts",
    },
    {
      name: "attempts greater than 10",
      input: withStep({
        maxAttempts: 11,
      }),
      field: "steps.0.maxAttempts",
    },
    {
      name: "fractional attempts",
      input: withStep({
        maxAttempts: 2.5,
      }),
      field: "steps.0.maxAttempts",
    },
    {
      name: "string attempts",
      input: withStep({
        maxAttempts: "3",
      }),
      field: "steps.0.maxAttempts",
    },
    {
      name: "null attempts",
      input: withStep({
        maxAttempts: null,
      }),
      field: "steps.0.maxAttempts",
    },
  ])("rejects $name", ({ input, field }) => {
    expectValidationError(input, field);
  });
});

describe("Create workflow validation - HTTP configuration", () => {
  it.each([
    {
      name: "missing configuration",
      input: createValidInput({
        steps: [withoutField(createValidStep(), "config")],
      }),
      field: "steps.0.config",
    },
    {
      name: "array configuration",
      input: withStep({
        config: [],
      }),
      field: "steps.0.config",
    },
    {
      name: "null configuration",
      input: withStep({
        config: null,
      }),
      field: "steps.0.config",
    },
    {
      name: "unsupported HTTP method",
      input: withConfig({
        method: "CONNECT",
      }),
      field: "steps.0.config.method",
    },
    {
      name: "lowercase HTTP method",
      input: withConfig({
        method: "post",
      }),
      field: "steps.0.config.method",
    },
    {
      name: "missing HTTP method",
      input: withStep({
        config: withoutField(createValidConfig(), "method"),
      }),
      field: "steps.0.config.method",
    },
    {
      name: "missing URL",
      input: withStep({
        config: withoutField(createValidConfig(), "url"),
      }),
      field: "steps.0.config.url",
    },
    {
      name: "non-string URL",
      input: withConfig({
        url: 123,
      }),
      field: "steps.0.config.url",
    },
    {
      name: "blank URL",
      input: withConfig({
        url: "   ",
      }),
      field: "steps.0.config.url",
    },
    {
      name: "malformed URL",
      input: withConfig({
        url: "https://[invalid]",
      }),
      field: "steps.0.config.url",
    },
    {
      name: "relative URL",
      input: withConfig({
        url: "/payments",
      }),
      field: "steps.0.config.url",
    },
    {
      name: "unsupported URL protocol",
      input: withConfig({
        url: "ftp://example.com/file",
      }),
      field: "steps.0.config.url",
    },
    {
      name: "URL without explicit authority separator",
      input: withConfig({
        url: "https:example.com",
      }),
      field: "steps.0.config.url",
    },
    {
      name: "URL containing embedded credentials",
      input: withConfig({
        url: "https://user:password@example.com",
      }),
      field: "steps.0.config.url",
    },
    {
      name: "unknown HTTP configuration field",
      input: withConfig({
        headers: {},
      }),
      field: "steps.0.config.headers",
    },
    {
      name: "URL exceeding 2048 characters",
      input: withConfig({
        url: "https://example.com/" + "a".repeat(2048),
      }),
      field: "steps.0.config.url",
    },
  ])("rejects $name", ({ input, field }) => {
    expectValidationError(input, field);
  });
});

describe("Create workflow validation - nested error paths", () => {
  it("reports the correct field path for an invalid second step", () => {
    const input = createValidInput({
      steps: [
        createValidStep({
          name: "First Step",
        }),
        createValidStep({
          name: "Second Step",
          config: createValidConfig({
            method: "INVALID",
          }),
        }),
      ],
    });

    expectValidationError(input, "steps.1.config.method");
  });
});

describe("Create workflow validation - PostgreSQL compatibility", () => {
  it.each([
    {
      name: "null character in workflow name",
      input: createValidInput({
        name: "Workflow\u0000A",
      }),
      field: "name",
    },
    {
      name: "null character in description",
      input: createValidInput({
        description: "Description\u0000A",
      }),
      field: "description",
    },
    {
      name: "null character in step name",
      input: withStep({
        name: "Step\u0000A",
      }),
      field: "steps.0.name",
    },
  ])("rejects $name", ({ input, field }) => {
    expectValidationError(input, field);
  });
});
