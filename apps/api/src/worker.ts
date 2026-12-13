/**
 * Cloudflare Workers fetch entrypoint for the WERVI API.
 *
 * This is additive and does not replace the existing Node/Fastify entrypoint
 * (main.ts). The Worker runtime uses the fetch API (no fastify.listen()).
 * Business logic, schemas, auth, and DB access remain shared where possible.
 *
 * Phase 2A: environment validation plus real liveness/readiness probes.
 * Full route mapping to the existing Fastify handlers is a follow-up task.
 * Password hashing remains delegated to Better Auth's defaults (unchanged).
 * No security weakening is introduced.
 */

import { createHyperdriveDatabase, type Database } from '@wervi/db';
import { parseEnv, type WorkerEnv } from './config/env.js';

/** Keep in sync with `APP_VERSION` in app.ts (reported by both runtimes). */
const APP_VERSION = '0.1.0';

/** Isolate start time; mirrors the `startedAt` uptime basis in routes/health.ts. */
const STARTED_AT = Date.now();

export interface CloudflareEnv {
  // Secrets (set via wrangler/Cloudflare dashboard, never committed)
  BETTER_AUTH_SECRET?: string;
  DATABASE_URL?: string; // not used in Workers; prefer HYPERDRIVE
  // Hyperdrive binding
  HYPERDRIVE?: {
    connectionString: string;
  };
  // Optional platform vars
  NODE_ENV?: string;
  LOG_LEVEL?: string;
  API_BASE_URL?: string;
  CORS_ORIGINS?: string;
  BETTER_AUTH_URL?: string;
  BETTER_AUTH_TRUSTED_ORIGINS?: string;
  BETTER_AUTH_COOKIE_SAME_SITE?: 'lax' | 'none';
  PORT?: string;
  API_PORT?: string;
  API_HOST?: string;
  API_EXPOSE_DOCS?: string;
  API_BODY_LIMIT_BYTES?: string;
  API_REQUEST_TIMEOUT_MS?: string;
  API_RATE_LIMIT_MAX?: string;
  API_RATE_LIMIT_WINDOW_MS?: string;
  DATABASE_SSL?: string;
  DATABASE_POOL_MAX?: string;
  DATABASE_STATEMENT_TIMEOUT_MS?: string;
  SERVICE_NAME?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Validates the Worker's environment.
 *
 * `requireDatabaseUrl: false` because the connection string arrives through
 * the `HYPERDRIVE` binding, not the environment. Everything else — including
 * the production checks — is validated exactly as in Node.
 */
function loadWorkerEnv(env: CloudflareEnv): WorkerEnv {
  return parseEnv(env as Record<string, string | undefined>, {
    requireDatabaseUrl: false,
  });
}

export default {
  async fetch(request: Request, env: CloudflareEnv): Promise<Response> {
    const url = new URL(request.url);

    // Liveness: no dependency calls (same contract as routes/health.ts).
    if (url.pathname === '/health') {
      let workerEnv: WorkerEnv;
      try {
        workerEnv = loadWorkerEnv(env);
      } catch {
        // Node refuses to boot on invalid configuration, so no liveness
        // endpoint answers at all. The Worker equivalently fails the probe
        // instead of reporting healthy. Validation details stay out of the
        // response — they describe configuration and must not be exposed.
        return json(
          {
            error: {
              code: 'service_unavailable',
              message: 'Environment configuration is invalid',
              requestId: crypto.randomUUID(),
            },
          },
          503,
        );
      }

      // Body matches `healthResponseSchema` (strict) field for field.
      return json({
        status: 'ok',
        service: workerEnv.SERVICE_NAME,
        version: APP_VERSION,
        environment: workerEnv.NODE_ENV,
        uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
        timestamp: new Date().toISOString(),
      });
    }

    // Readiness: checks dependencies; 503 when degraded, mirroring
    // routes/health.ts (`checks` values are strictly 'up' | 'down').
    if (url.pathname === '/health/ready') {
      const checks: Record<string, 'up' | 'down'> = {};

      try {
        loadWorkerEnv(env);
        checks['configuration'] = 'up';
      } catch {
        checks['configuration'] = 'down';
      }

      try {
        // Throws when the HYPERDRIVE binding is absent; otherwise issues a
        // real `select 1` through Hyperdrive.
        const database = createWorkerDb(env);
        await database.sql`select 1`;
        checks['database'] = 'up';
      } catch {
        // Deliberately no error details: driver messages can embed connection
        // information, which must neither be logged nor returned.
        console.error('readiness check failed: database');
        checks['database'] = 'down';
      }

      const ready = Object.values(checks).every((state) => state === 'up');

      return json(
        {
          status: ready ? ('ready' as const) : ('degraded' as const),
          checks,
        },
        ready ? 200 : 503,
      );
    }

    // Basic auth path stubs to confirm routing surface exists
    if (url.pathname.startsWith('/auth')) {
      return json(
        {
          error: {
            code: 'not_implemented',
            message: 'Auth routing via Worker fetch not yet wired',
            requestId: crypto.randomUUID(),
          },
        },
        501,
      );
    }

    return json(
      {
        error: {
          code: 'not_found',
          message: 'Route not found in Worker skeleton',
          requestId: crypto.randomUUID(),
        },
      },
      404,
    );
  },
};

let pooled: Database | undefined;

/**
 * The isolate's Postgres pool.
 *
 * Created lazily and reused for the isolate's lifetime: Cloudflare fixes the
 * bindings per isolate, so the HYPERDRIVE connection string cannot change
 * underneath a live instance. Throws when the binding is missing, which the
 * readiness probe converts into a `degraded` result.
 */
export function createWorkerDb(env: CloudflareEnv): Database {
  if (!env.HYPERDRIVE?.connectionString) {
    throw new Error(
      'HYPERDRIVE.connectionString binding is required in Workers',
    );
  }
  pooled ??= createHyperdriveDatabase(env.HYPERDRIVE.connectionString, {
    applicationName: 'wervi-api-worker',
  });
  return pooled;
}
