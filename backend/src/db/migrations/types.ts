export interface Migration {
  readonly version: number;
  readonly filename: string;
  readonly sql: string;
  readonly checksum: string;
}

export interface AppliedMigration {
  readonly version: number;
  readonly filename: string;
  readonly checksum: string;
  readonly appliedAt: Date;
}
