import { describe, it, expect } from "vitest";

import { parseWorkflowId } from "../../src/api/validation/workflowId.js";

import { ValidationError } from "../../src/api/validation/validationError.js";

describe("parseWorkflowId", () => {
  it.each(["1", "42", "9007199254740993", "9223372036854775807"])(
    "should accept valid workflow ID: %s",
    (value) => {
      expect(parseWorkflowId(value)).toBe(value);
    },
  );

  const invalidIds: unknown[] = [
    "",
    " ",
    "0",
    "-1",
    "+42",
    "01",
    "42abc",
    "1.5",
    "1e3",
    "0x2a",
    " 42",
    "42 ",
    "42\n",
    "9223372036854775808",
    "1".repeat(100),
    42,
    null,
    undefined,
    {},
    ["42"],
  ];

  it.each(invalidIds.map((value) => ({ value })))(
    "should reject invalid workflow ID: $value",
    ({ value }) => {
      expect(() => parseWorkflowId(value)).toThrow(ValidationError);
    },
  );
});
