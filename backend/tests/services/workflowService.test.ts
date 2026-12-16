import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Pool, PoolClient } from "pg";

import type { CreateWorkflowInput } from "../../src/domain/workflow.js";

import type {
  WorkflowRecord,
  WorkflowStepRecord,
} from "../../src/repositories/types.js";

import { withTransaction } from "../../src/db/withTransaction.js";
import { insertWorkflow } from "../../src/repositories/workflowRepository.js";
import { insertWorkflowSteps } from "../../src/repositories/workflowStepRepository.js";

import { createWorkflow } from "../../src/services/workflowService.js";

vi.mock("../../src/db/withTransaction.js", () => ({
  withTransaction: vi.fn(),
}));

vi.mock("../../src/repositories/workflowRepository.js", () => ({
  insertWorkflow: vi.fn(),
}));

vi.mock("../../src/repositories/workflowStepRepository.js", () => ({
  insertWorkflowSteps: vi.fn(),
}));

const mockWithTransaction = vi.mocked(withTransaction);
const mockInsertWorkflow = vi.mocked(insertWorkflow);
const mockInsertWorkflowSteps = vi.mocked(insertWorkflowSteps);

function createInput(): CreateWorkflowInput {
  return {
    name: "Customer Workflow",
    description: "Process customer information",
    steps: [
      {
        name: "Fetch customer",
        stepType: "HTTP",
        config: {
          method: "GET",
          url: "https://example.com/customers/1",
        },
        maxAttempts: 3,
      },
      {
        name: "Update customer",
        stepType: "HTTP",
        config: {
          method: "PATCH",
          url: "https://example.com/customers/1",
        },
        maxAttempts: 5,
      },
      {
        name: "Send notification",
        stepType: "HTTP",
        config: {
          method: "POST",
          url: "https://example.com/notifications",
        },
        maxAttempts: 2,
      },
    ],
  };
}

function createWorkflowRecord(): WorkflowRecord {
  return {
    id: "42",
    name: "Customer Workflow",
    description: "Process customer information",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };
}

function createStepRecords(): WorkflowStepRecord[] {
  return createInput().steps.map((step, index) => ({
    ...step,
    id: String(101 + index),
    workflowId: "42",
    position: index + 1,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  }));
}

describe("createWorkflow service", () => {
  const pool = {} as Pool;
  const client = {} as PoolClient;

  beforeEach(() => {
    vi.resetAllMocks();

    mockWithTransaction.mockImplementation(async (_pool, operation) => {
      return operation(client);
    });

    mockInsertWorkflow.mockResolvedValue(createWorkflowRecord());

    mockInsertWorkflowSteps.mockResolvedValue(createStepRecords());
  });

  it("should reject a workflow without steps", async () => {
    const input: CreateWorkflowInput = {
      ...createInput(),
      steps: [],
    };

    await expect(createWorkflow(pool, input)).rejects.toThrow(
      "Workflow must contain at least one step",
    );

    expect(mockWithTransaction).not.toHaveBeenCalled();

    expect(mockInsertWorkflow).not.toHaveBeenCalled();

    expect(mockInsertWorkflowSteps).not.toHaveBeenCalled();
  });

  it("should derive sequential step positions", async () => {
    const input = createInput();

    const originalInput = structuredClone(input);

    await createWorkflow(pool, input);

    expect(mockInsertWorkflowSteps).toHaveBeenCalledTimes(1);

    const insertedSteps = mockInsertWorkflowSteps.mock.calls[0]?.[2];

    expect(insertedSteps).toEqual([
      {
        ...originalInput.steps[0],
        position: 1,
      },
      {
        ...originalInput.steps[1],
        position: 2,
      },
      {
        ...originalInput.steps[2],
        position: 3,
      },
    ]);

    expect(input).toEqual(originalInput);
  });

  it("should coordinate repository operations using the same transaction client", async () => {
    const input = createInput();

    mockInsertWorkflow.mockImplementationOnce(async () => {
      expect(mockInsertWorkflowSteps).not.toHaveBeenCalled();

      return createWorkflowRecord();
    });

    await createWorkflow(pool, input);

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);

    expect(mockWithTransaction.mock.calls[0]?.[0]).toBe(pool);

    expect(mockInsertWorkflow).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflowSteps).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflow.mock.calls[0]?.[0]).toBe(client);

    expect(mockInsertWorkflowSteps.mock.calls[0]?.[0]).toBe(client);

    expect(mockInsertWorkflow).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        name: input.name,
        description: input.description,
      }),
    );

    expect(mockInsertWorkflowSteps.mock.calls[0]?.[1]).toBe("42");
  });

  it("should return the workflow with its persisted steps", async () => {
    const workflow = createWorkflowRecord();
    const steps = createStepRecords();

    mockInsertWorkflow.mockResolvedValueOnce(workflow);

    mockInsertWorkflowSteps.mockResolvedValueOnce(steps);

    const result = await createWorkflow(pool, createInput());

    expect(result).toEqual({
      ...workflow,
      steps,
    });
  });

  it("should propagate workflow insertion errors", async () => {
    const error = new Error("Workflow insertion failed");

    mockInsertWorkflow.mockRejectedValueOnce(error);

    await expect(createWorkflow(pool, createInput())).rejects.toBe(error);

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflow).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflowSteps).not.toHaveBeenCalled();
  });

  it("should propagate workflow step insertion errors", async () => {
    const error = new Error("Workflow step insertion failed");

    mockInsertWorkflowSteps.mockRejectedValueOnce(error);

    await expect(createWorkflow(pool, createInput())).rejects.toBe(error);

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflow).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflowSteps).toHaveBeenCalledTimes(1);
  });

  it("should propagate transaction commit failure", async () => {
    const commitError = new Error("Transaction commit failed");

    mockWithTransaction.mockImplementationOnce(async (_pool, operation) => {
      await operation(client);

      throw commitError;
    });

    await expect(createWorkflow(pool, createInput())).rejects.toBe(commitError);

    expect(mockInsertWorkflow).toHaveBeenCalledTimes(1);

    expect(mockInsertWorkflowSteps).toHaveBeenCalledTimes(1);

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
  });
});
