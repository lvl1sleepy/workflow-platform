import type { PoolClient } from "pg";

export type Queryable = Pick<PoolClient, "query">;
