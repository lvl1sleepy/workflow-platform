import { describe, it, expect, vi } from "vitest";

import request from "supertest";

import { createApp } from "../src/app.js";

import type {
  CreatedWorkflow,
  CreateWorkflowOperation,
  GetWorkflowByIdOperation,
  WorkflowWithSteps,
} from "../src/services/workflowService.js";

import { WorkflowNotFoundError } from "../src/domain/workflowError.js";

describe("POST /workflows", () => {
  it("should create a workflow and return 201 with its location", async () => {
    const createdAt = new Date("2026-01-01T00:00:00Z");

    const createdWorkflow: CreatedWorkflow = {
      id: "42",
      name: "Customer Workflow",
      description: null,
      createdAt,
      steps: [
        {
          id: "101",
          workflowId: "42",
          position: 1,
          name: "Fetch customer",
          stepType: "HTTP",
          config: {
            method: "GET",
            url: "https://example.com/customers/1",
          },
          maxAttempts: 3,
          createdAt,
        },
      ],
    };

    const createWorkflow = vi
      .fn<CreateWorkflowOperation>()
      .mockResolvedValue(createdWorkflow);

    const checkDatabase = vi.fn(async () => {});

    const app = createApp({
      checkDatabase,
      createWorkflow,
      getWorkflowById: async () => {
        throw new Error("Unexpected workflow retrieval call");
      },
    });

    const response = await request(app)
      .post("/workflows")
      .send({
        name: "  Customer Workflow  ",
        steps: [
          {
            name: "Fetch customer",
            stepType: "HTTP",
            config: {
              method: "GET",
              url: "https://example.com/customers/1",
            },
          },
        ],
      });

    expect(response.status).toBe(201);

    expect(response.headers.location).toBe("/workflows/42");

    expect(response.headers["content-type"]).toMatch(/application\/json/);

    expect(response.body).toEqual({
      ...createdWorkflow,
      createdAt: createdAt.toISOString(),
      steps: createdWorkflow.steps.map((step) => ({
        ...step,
        createdAt: step.createdAt.toISOString(),
      })),
    });

    expect(createWorkflow).toHaveBeenCalledTimes(1);

    expect(createWorkflow).toHaveBeenCalledWith({
      name: "Customer Workflow",
      description: null,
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
      ],
    });

    expect(checkDatabase).not.toHaveBeenCalled();
  });
});

describe("HTTP error handling", () => {
  function setup() {
    const createWorkflow = vi
      .fn<CreateWorkflowOperation>()
      .mockRejectedValue(new Error("Unexpected workflow creation call"));

    const checkDatabase = vi.fn(async () => {});

    const app = createApp({
      checkDatabase,
      createWorkflow,
      getWorkflowById: async () => {
        throw new Error("Unexpected workflow retrieval call");
      },
    });

    return {
      app,
      createWorkflow,
    };
  }

  it("should return 400 when workflow validation fails", async () => {
    const { app, createWorkflow } = setup();

    const response = await request(app).post("/workflows").send({
      name: "",
      steps: [],
    });

    expect(response.status).toBe(400);

    expect(response.headers["content-type"]).toMatch(/application\/json/);

    expect(response.body).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        details: [
          {
            field: "name",
            message: "Must contain between 1 and 200 characters",
          },
        ],
      },
    });

    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it("should return 400 for malformed JSON", async () => {
    const { app, createWorkflow } = setup();

    const response = await request(app)
      .post("/workflows")
      .set("Content-Type", "application/json")
      .send('{"name":');

    expect(response.status).toBe(400);

    expect(response.body).toEqual({
      error: {
        code: "INVALID_JSON",
        message: "Invalid JSON request body",
      },
    });

    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it("should return 413 when the request body is too large", async () => {
    const { app, createWorkflow } = setup();

    const response = await request(app)
      .post("/workflows")
      .send({
        name: "a".repeat(110 * 1024),
        steps: [],
      });

    expect(response.status).toBe(413);

    expect(response.body).toEqual({
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body is too large",
      },
    });

    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it("should return a sanitized 500 response when the service fails", async () => {
    const { app, createWorkflow } = setup();

    const error = new Error("relation public.workflows does not exist");

    createWorkflow.mockRejectedValueOnce(error);

    const response = await request(app)
      .post("/workflows")
      .send({
        name: "Customer Workflow",
        steps: [
          {
            name: "Fetch customer",
            stepType: "HTTP",
            config: {
              method: "GET",
              url: "https://example.com/customers/1",
            },
          },
        ],
      });

    expect(response.status).toBe(500);

    expect(response.body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });

    expect(response.text).not.toContain(error.message);

    expect(response.body.error).not.toHaveProperty("stack");

    expect(createWorkflow).toHaveBeenCalledTimes(1);
  });

  it("should return a structured 404 for an unknown route", async () => {
    const { app, createWorkflow } = setup();

    const response = await request(app).get("/nonexistent-route");

    expect(response.status).toBe(404);

    expect(response.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });

    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it.each([
    ["Content-Encoding", "unsupported-encoding"],
    ["Content-Type", "application/json; charset=iso-8859-1"],
  ])("should return 415 for unsupported %s", async (header, value) => {
    const { app, createWorkflow } = setup();

    const response = await request(app)
      .post("/workflows")
      .set("Content-Type", "application/json")
      .set(header, value)
      .send("{}");

    expect(response.status).toBe(415);

    expect(response.body).toEqual({
      error: {
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported request encoding or charset",
      },
    });

    expect(createWorkflow).not.toHaveBeenCalled();
  });
});

describe("GET /workflows/:workflowId", () => {
  function setup() {
    const checkDatabase = vi.fn(async () => {});

    const createWorkflow = vi
      .fn<CreateWorkflowOperation>()
      .mockRejectedValue(new Error("Unexpected workflow creation call"));

    const getWorkflowById = vi
      .fn<GetWorkflowByIdOperation>()
      .mockRejectedValue(new Error("Unexpected workflow retrieval call"));

    const app = createApp({
      checkDatabase,
      createWorkflow,
      getWorkflowById,
    });

    return {
      app,
      checkDatabase,
      createWorkflow,
      getWorkflowById,
    };
  }

  it("should return a workflow with its steps", async () => {
    const { app, getWorkflowById, createWorkflow } = setup();

    const workflowId = "9007199254740993";

    const createdAt = new Date("2026-01-01T00:00:00Z");

    const workflow: WorkflowWithSteps = {
      id: workflowId,
      name: "Customer Workflow",
      description: "Process customer information",
      createdAt,
      steps: [
        {
          id: "101",
          workflowId,
          position: 1,
          name: "Fetch customer",
          stepType: "HTTP",
          config: {
            method: "GET",
            url: "https://example.com/customers/1",
          },
          maxAttempts: 3,
          createdAt,
        },
      ],
    };

    getWorkflowById.mockResolvedValueOnce(workflow);

    const response = await request(app).get(`/workflows/${workflowId}`);

    expect(response.status).toBe(200);

    expect(response.headers["content-type"]).toMatch(/application\/json/);

    expect(response.body).toEqual({
      ...workflow,
      createdAt: createdAt.toISOString(),
      steps: workflow.steps.map((step) => ({
        ...step,
        createdAt: step.createdAt.toISOString(),
      })),
    });

    expect(getWorkflowById).toHaveBeenCalledTimes(1);

    expect(getWorkflowById).toHaveBeenCalledWith(workflowId);

    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it.each(["abc", "0", "9223372036854775808"])(
    "should reject invalid workflow ID: %s",
    async (workflowId) => {
      const { app, getWorkflowById } = setup();

      const response = await request(app).get(`/workflows/${workflowId}`);

      expect(response.status).toBe(400);

      expect(response.body).toEqual({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: [
            {
              field: "workflowId",
              message: "Must be a positive PostgreSQL BIGINT ID",
            },
          ],
        },
      });

      expect(getWorkflowById).not.toHaveBeenCalled();
    },
  );

  it("should return 404 when the workflow does not exist", async () => {
    const { app, getWorkflowById } = setup();

    getWorkflowById.mockRejectedValueOnce(new WorkflowNotFoundError("999"));

    const response = await request(app).get("/workflows/999");

    expect(response.status).toBe(404);

    expect(response.body).toEqual({
      error: {
        code: "WORKFLOW_NOT_FOUND",
        message: "Workflow not found",
      },
    });

    expect(getWorkflowById).toHaveBeenCalledTimes(1);

    expect(getWorkflowById).toHaveBeenCalledWith("999");
  });

  it("should return a sanitized 500 when retrieval fails", async () => {
    const { app, getWorkflowById } = setup();

    const error = new Error("PostgreSQL connection terminated");

    getWorkflowById.mockRejectedValueOnce(error);

    const response = await request(app).get("/workflows/42");

    expect(response.status).toBe(500);

    expect(response.body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });

    expect(response.text).not.toContain(error.message);

    expect(getWorkflowById).toHaveBeenCalledTimes(1);

    expect(getWorkflowById).toHaveBeenCalledWith("42");
  });
});
