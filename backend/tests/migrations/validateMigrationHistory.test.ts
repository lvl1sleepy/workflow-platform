import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";

import type {
  Migration,
  AppliedMigration,
} from "../../src/db/migrations/types.js";

import {
  validateMigrationHistory,
} from "../../src/db/migrations/validateMigrationHistory.js";

function createMigration(version: number): Migration {
  const sql = `SELECT ${version};`;

  return {
    version,
    filename: `${String(version).padStart(3, "0")}_test.sql`,
    sql,
    checksum: createHash("sha256")
      .update(sql)
      .digest("hex"),
  };
}

function createAppliedMigration(
  migration: Migration,
): AppliedMigration {
  return {
    version: migration.version,
    filename: migration.filename,
    checksum: migration.checksum,
    appliedAt: new Date("2026-01-01T00:00:00Z"),
  };
}

describe("validateMigrationHistory", () => {
  it("should return all migrations when history is empty", () => {
    const migrations = [
      createMigration(1),
      createMigration(2),
      createMigration(3),
    ];

    const pending = validateMigrationHistory(migrations, []);

    expect(pending).toEqual(migrations);
  });

  it("should return only pending migrations", () => {
    const first = createMigration(1);
    const second = createMigration(2);
    const third = createMigration(3);

    const migrations = [first, second, third];

    const applied = [
      createAppliedMigration(first),
      createAppliedMigration(second),
    ];

    const pending = validateMigrationHistory(migrations, applied);

    expect(pending).toEqual([third]);
  });

  it("should return an empty array when all migrations are applied", () => {
    const migrations = [
      createMigration(1),
      createMigration(2),
      createMigration(3),
    ];

    const applied = migrations.map(createAppliedMigration);

    const pending = validateMigrationHistory(migrations, applied);

    expect(pending).toEqual([]);
  });

  it("should reject a missing applied migration", () => {
    const first = createMigration(1);
    const second = createMigration(2);
    const third = createMigration(3);

    const migrations = [first, third];

    const applied = [
      createAppliedMigration(first),
      createAppliedMigration(second),
    ];

    expect(() => validateMigrationHistory(migrations, applied)).toThrow(
      "Previously applied migration is missing: 2",
    );
  });

  it("should reject a renamed applied migration", () => {
    const migration = createMigration(1);

    const applied: AppliedMigration = {
      ...createAppliedMigration(migration),
      filename: "001_old_filename.sql",
    };

    expect(() => validateMigrationHistory([migration], [applied])).toThrow(
      "Migration filename mismatch: 1",
    );
  });

  it("should reject a modified applied migration", () => {
    const migration = createMigration(1);

    const applied: AppliedMigration = {
      ...createAppliedMigration(migration),
      checksum: createHash("sha256").update("SELECT 999;").digest("hex"),
    };

    expect(() => validateMigrationHistory([migration], [applied])).toThrow(
      "Migration checksum mismatch: 1",
    );
  });

  it("should reject an out-of-order migration", () => {
    const first = createMigration(1);
    const second = createMigration(2);
    const third = createMigration(3);

    const migrations = [first, second, third];

    const applied = [
      createAppliedMigration(first),
      createAppliedMigration(third),
    ];

    expect(() => validateMigrationHistory(migrations, applied)).toThrow(
      "Out-of-order migration: 2",
    );
  });

  it("should allow non-contiguous migration versions", () => {
    const first = createMigration(1);
    const third = createMigration(3);
    const fifth = createMigration(5);

    const migrations = [first, third, fifth];

    const applied = [
      createAppliedMigration(first),
      createAppliedMigration(third),
    ];

    const pending = validateMigrationHistory(migrations, applied);

    expect(pending).toEqual([fifth]);
  });

  it("should not mutate the input arrays or their contents", () => {
    const first = createMigration(1);
    const second = createMigration(2);
    const third = createMigration(3);

    const migrations = [first, second, third];

    const applied = [createAppliedMigration(first)];

    const originalMigrations = structuredClone(migrations);
    const originalApplied = structuredClone(applied);

    const pending = validateMigrationHistory(migrations, applied);

    expect(migrations).toEqual(originalMigrations);
    expect(applied).toEqual(originalApplied);

    expect(pending).toEqual([second, third]);
    expect(pending).not.toBe(migrations);
  });

  it("should preserve the execution order of pending migrations", () => {
    const first = createMigration(1);
    const second = createMigration(2);
    const fourth = createMigration(4);
    const seventh = createMigration(7);

    const migrations = [first, second, fourth, seventh];

    const applied = [createAppliedMigration(first)];

    const pending = validateMigrationHistory(migrations, applied);

    expect(pending).toEqual([second, fourth, seventh]);

    expect(pending.map((migration) => migration.version)).toEqual([2, 4, 7]);
  });
});