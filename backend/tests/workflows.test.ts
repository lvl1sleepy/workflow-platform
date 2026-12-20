import { describe, it, expect, vi } from "vitest";

import request from "supertest";

import { createApp } from "../src/app.js";

import type {
  CreatedWorkflow,
  CreateWorkflowOperation,
} from "../src/services/workflowService.js";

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
