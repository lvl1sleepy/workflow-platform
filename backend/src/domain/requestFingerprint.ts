import { createHash } from "node:crypto";

import type { JsonObject, JsonValue } from "./workflowRun.js";

function canonicalizeJson(value: JsonValue): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeJson).join(",")}]`;
  }

  const entries = Object.entries(value).sort(([left], [right]) => {
    if (left < right) return -1;
    if (left > right) return 1;

    return 0;
  });

  return `{${entries
    .map(([key, child]) => `${JSON.stringify(key)}:${canonicalizeJson(child)}`)
    .join(",")}}`;
}

export function createRequestFingerprint(input: JsonObject): string {
  const canonicalJson = canonicalizeJson(input);

  return createHash("sha256").update(canonicalJson, "utf8").digest("hex");
}
