import { describe, expect, it, vi } from 'vitest';
import worker, { type CloudflareEnv } from '../src/worker.js';
import {
  healthResponseSchema,
  readinessResponseSchema,
} from '../src/routes/health.js';

// No DATABASE_URL and no HYPERDRIVE: the Worker contract lets the connection
// string arrive via the binding, and liveness must not need either anyway.
const VALID_ENV: CloudflareEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
};

async function get(pathname: string, env: CloudflareEnv) {
  const response = await worker.fetch(
    new Request(`http://worker.test${pathname}`),
    env,
  );
  return { response, body: await response.json() };
}

describe('worker health endpoints', () => {
  it('serves liveness without a database binding', async () => {
    const { response, body } = await get('/health', VALID_ENV);

    expect(response.status).toBe(200);
    // The strict shared schema rejects extra, missing, or mistyped fields.
    expect(healthResponseSchema.safeParse(body).success).toBe(true);
    expect(body.status).toBe('ok');
    expect(body.environment).toBe('test');
    expect(typeof body.uptimeSeconds).toBe('number');
  });

  it('fails liveness when environment configuration is invalid', async () => {
    const { response, body } = await get('/health', {
      NODE_ENV: 'production',
      LOG_LEVEL: 'silent',
    });

    expect(response.status).toBe(503);
    expect(body.error.code).toBe('service_unavailable');
    // Configuration details must not leak to a probe caller.
    expect(body.error.message).not.toMatch(/BETTER_AUTH_SECRET|DATABASE_URL/);
  });

  it('reports degraded readiness when the Hyperdrive binding is missing', async () => {
    const { response, body } = await get('/health/ready', VALID_ENV);

    expect(response.status).toBe(503);
    expect(readinessResponseSchema.safeParse(body).success).toBe(true);
    expect(body.status).toBe('degraded');
    expect(body.checks.configuration).toBe('up');
    expect(body.checks.database).toBe('down');
  });

  it('reports degraded readiness when the database is unreachable', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Closed loopback port: the connection is refused immediately and no
    // real database (Neon included) is contacted.
    const { response, body } = await get('/health/ready', {
      ...VALID_ENV,
      HYPERDRIVE: { connectionString: 'postgresql://127.0.0.1:1/wervi_test' },
    });

    expect(response.status).toBe(503);
    expect(readinessResponseSchema.safeParse(body).success).toBe(true);
    expect(body.status).toBe('degraded');
    expect(body.checks.configuration).toBe('up');
    expect(body.checks.database).toBe('down');
    // The probe must not echo driver messages (they can embed connection info).
    expect(errorLog).toHaveBeenCalled();
    expect(errorLog.mock.calls[0]?.[0]).toBe(
      'readiness check failed: database',
    );

    errorLog.mockRestore();
  });

  it('reports degraded readiness when configuration is invalid', async () => {
    const { response, body } = await get('/health/ready', {
      NODE_ENV: 'production',
      LOG_LEVEL: 'silent',
    });

    expect(response.status).toBe(503);
    expect(readinessResponseSchema.safeParse(body).success).toBe(true);
    expect(body.status).toBe('degraded');
    expect(body.checks.configuration).toBe('down');
    expect(body.checks.database).toBe('down');
  });
});
