import { describe, it, expect } from "vitest";

import { createHash } from "node:crypto";

import { createRequestFingerprint } from "../../src/domain/requestFingerprint.js";

import type { JsonObject } from "../../src/domain/workflowRun.js";

interface FingerprintCase {
  description: string;
  left: JsonObject;
  right: JsonObject;
}

const equivalentCases: FingerprintCase[] = [
  {
    description: "identical inputs",
    left: { customerId: "123" },
    right: { customerId: "123" },
  },
  {
    description: "different object key order",
    left: { name: "Alex", active: true },
    right: { active: true, name: "Alex" },
  },
  {
    description: "different nested object key order",
    left: {
      customer: {
        id: "123",
        name: "Alex",
      },
    },
    right: {
      customer: {
        name: "Alex",
        id: "123",
      },
    },
  },
  {
    description: "different object key order inside arrays",
    left: {
      customers: [
        { id: "1", active: true },
        { id: "2", active: false },
      ],
    },
    right: {
      customers: [
        { active: true, id: "1" },
        { active: false, id: "2" },
      ],
    },
  },
];

const differentCases: FingerprintCase[] = [
  {
    description: "different array element order",
    left: { values: [1, 2, 3] },
    right: { values: [3, 2, 1] },
  },
  {
    description: "changed primitive value",
    left: { customerId: "123" },
    right: { customerId: "456" },
  },
  {
    description: "number compared with string",
    left: { customerId: 123 },
    right: { customerId: "123" },
  },
  {
    description: "missing property compared with null",
    left: { customerId: null },
    right: {},
  },
];

describe("createRequestFingerprint", () => {
  it.each(equivalentCases)(
    "should generate the same fingerprint for $description",
    ({ left, right }) => {
      expect(createRequestFingerprint(left)).toBe(
        createRequestFingerprint(right),
      );
    },
  );

  it.each(differentCases)(
    "should generate different fingerprints for $description",
    ({ left, right }) => {
      expect(createRequestFingerprint(left)).not.toBe(
        createRequestFingerprint(right),
      );
    },
  );

  it("should return a lowercase SHA-256 hexadecimal digest", () => {
    const fingerprint = createRequestFingerprint({
      customerId: "123",
    });

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("should not mutate the original input", () => {
    const input: JsonObject = {
      z: [
        { b: 2, a: 1 },
        { d: 4, c: 3 },
      ],
      a: {
        y: 2,
        x: 1,
      },
    };

    const originalInput = structuredClone(input);
    const originalJson = JSON.stringify(input);

    createRequestFingerprint(input);

    expect(input).toEqual(originalInput);
    expect(JSON.stringify(input)).toBe(originalJson);
  });

  it("should hash the expected canonical JSON representation", () => {
    const input: JsonObject = {
      z: [
        {
          b: null,
          a: 'a"b\\c',
        },
      ],
      a: {
        y: 2,
        x: 1,
      },
    };

    const expectedCanonicalJson = JSON.stringify({
      a: {
        x: 1,
        y: 2,
      },
      z: [
        {
          a: 'a"b\\c',
          b: null,
        },
      ],
    });

    const expectedFingerprint = createHash("sha256")
      .update(expectedCanonicalJson, "utf8")
      .digest("hex");

    expect(createRequestFingerprint(input)).toBe(expectedFingerprint);
  });

  it("should include special object keys in the fingerprint", () => {
    const input: JsonObject = {
      ["__proto__"]: {
        value: 1,
      },
    };

    expect(createRequestFingerprint(input)).not.toBe(
      createRequestFingerprint({}),
    );
  });
});
