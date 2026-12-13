import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema/index.js';

export interface DatabaseOptions {
  url: string;
  ssl?: boolean;
  maxConnections?: number;
  statementTimeoutMs?: number;
  applicationName?: string;
  /**
   * postgres.js parses result types by inspecting the database's type catalog
   * on first use. Cloudflare Hyperdrive cannot cache those introspection
   * queries, so connections through it disable parsing and read columns as
   * their raw wire representation.
   */
  fetchTypes?: boolean;
}

export interface Database {
  db: PostgresJsDatabase<typeof schema>;
  sql: Sql;
  close: () => Promise<void>;
}

/**
 * Builds a pool.
 *
 * `applicationName` is the only connection-level difference that matters for
 * observability, so it is the one thing a caller may override without owning
 * the whole option set.
 */
export function createDatabase(
  options: DatabaseOptions,
  overrides: { applicationName?: string } = {},
): Database {
  const sql = postgres(options.url, {
    max: options.maxConnections ?? 10,
    ssl: options.ssl === false ? false : 'require',
    idle_timeout: 20,
    connect_timeout: 15,
    fetch_types: options.fetchTypes ?? true,
    connection: {
      application_name:
        overrides.applicationName ?? options.applicationName ?? 'wervi',
      statement_timeout: options.statementTimeoutMs ?? 15_000,
    },
  });

  return {
    db: drizzle(sql, { schema, casing: 'snake_case' }),
    sql,
    close: async () => {
      await sql.end({ timeout: 5 });
    },
  };
}

/**
 * Builds a pool for a Cloudflare Hyperdrive binding.
 *
 * Hyperdrive terminates TLS on the Worker's behalf and pools the origin
 * connections itself, so the driver connects without TLS, keeps a small
 * per-isolate pool, and skips result type-parsing (which Hyperdrive cannot
 * cache). Everything else matches `createDatabase`.
 *
 * The connection string is passed in by the caller (`env.HYPERDRIVE.
 * connectionString`) rather than read from `process.env`, because a Worker has
 * no environment variables and no filesystem.
 */
export function createHyperdriveDatabase(
  connectionString: string,
  overrides: { applicationName?: string } = {},
): Database {
  return createDatabase(
    {
      url: connectionString,
      ssl: false,
      maxConnections: 5,
      fetchTypes: false,
    },
    overrides,
  );
}

let instance: Database | undefined;

/** Process-wide connection pool. Created on first use, reused thereafter. */
export function getDatabase(): Database {
  instance ??= createDatabase(loadDatabaseOptions());
  return instance;
}

export async function closeDatabase(): Promise<void> {
  if (instance === undefined) {
    return;
  }
  await instance.close();
  instance = undefined;
}

/**
 * Reads connection options from the environment.
 *
 * `urlOverride` exists so the integration test harness can point the same
 * parsing logic at `DATABASE_TEST_URL` without duplicating it or mutating
 * `process.env` behind the rest of the process's back. Production callers pass
 * nothing and get `DATABASE_URL`.
 */
export function loadDatabaseOptions(urlOverride?: string): DatabaseOptions {
  const url = urlOverride ?? process.env['DATABASE_URL'];
  if (url === undefined) {
    throw new Error('DATABASE_URL is not set');
  }
  return {
    url,
    ssl: process.env['DATABASE_SSL'] !== 'disable',
    maxConnections: toPositiveInt(process.env['DATABASE_POOL_MAX']) ?? 10,
    statementTimeoutMs:
      toPositiveInt(process.env['DATABASE_STATEMENT_TIMEOUT_MS']) ?? 15_000,
    applicationName: process.env['SERVICE_NAME'] ?? 'wervi-api',
  };
}

function toPositiveInt(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}
