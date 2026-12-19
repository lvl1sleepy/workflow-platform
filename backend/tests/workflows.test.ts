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
