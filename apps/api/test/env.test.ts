import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../src/config/env.js';

// env.ts no longer loads `.env` itself (the Node entry point does, without
// overriding existing process.env), but stubbing these keeps the suite
// deterministic no matter what an engineer has in their local `.env` or shell.
const BASE_ENV = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://localhost:5432/wervi_test',
  DATABASE_SSL: 'disable',
} satisfies Record<string, string>;

describe('environment configuration', () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries(BASE_ENV)) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    // getEnv() caches the parsed environment per module instance.
    vi.resetModules();
  });

  async function resolveEnv(): Promise<{
    port: number;
    host: string;
    cookieSameSite: 'lax' | 'none';
  }> {
    const { getEnv } = await import('../src/config/env.js');
    const env = getEnv();
    return {
      port: env.API_PORT,
      host: env.API_HOST,
      cookieSameSite: env.BETTER_AUTH_COOKIE_SAME_SITE,
    };
  }

  it('prefers the platform-injected PORT over API_PORT', async () => {
    vi.stubEnv('PORT', '8080');
    vi.stubEnv('API_PORT', '4000');

    await expect(resolveEnv()).resolves.toMatchObject({ port: 8080 });
  });

  it('falls back to API_PORT when PORT is not provided', async () => {
    vi.stubEnv('PORT', undefined);
    vi.stubEnv('API_PORT', '4100');

    await expect(resolveEnv()).resolves.toMatchObject({ port: 4100 });
  });

  it('defaults to 4000 when neither PORT nor API_PORT is provided', async () => {
    vi.stubEnv('PORT', undefined);
    vi.stubEnv('API_PORT', undefined);

    await expect(resolveEnv()).resolves.toMatchObject({ port: 4000 });
  });

  it('binds every interface by default', async () => {
    await expect(resolveEnv()).resolves.toMatchObject({ host: '0.0.0.0' });
  });

  it('defaults session cookies to SameSite=Lax', async () => {
    await expect(resolveEnv()).resolves.toMatchObject({
      cookieSameSite: 'lax',
    });
  });

  it('allows cross-site session cookies via `none`', async () => {
    vi.stubEnv('BETTER_AUTH_COOKIE_SAME_SITE', 'none');
    await expect(resolveEnv()).resolves.toMatchObject({
      cookieSameSite: 'none',
    });
  });
});

describe('parseEnv DATABASE_URL modes', () => {
  /** A source with no `DATABASE_URL`, as a Hyperdrive-bound Worker sees it. */
  const WORKER_SOURCE = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_SSL: 'disable',
  } satisfies Record<string, string>;

  /** A complete production source (minus `DATABASE_URL`). */
  const PRODUCTION_SOURCE = {
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
    DATABASE_SSL: 'disable',
    CORS_ORIGINS: 'https://wervi-web.example.workers.dev',
    API_EXPOSE_DOCS: 'false',
    // Placeholder satisfying the schema's length rule; not a real secret.
    BETTER_AUTH_SECRET: 'test-secret-placeholder-0000',
  } satisfies Record<string, string>;

  const workerMode = { requireDatabaseUrl: false } as const;

  it('requires DATABASE_URL by default (Node/Fastify contract)', () => {
    expect(() => parseEnv({ ...WORKER_SOURCE })).toThrow(/DATABASE_URL/);
  });

  it('permits omitting DATABASE_URL when requireDatabaseUrl is false', () => {
    const env = parseEnv({ ...WORKER_SOURCE }, workerMode);

    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.NODE_ENV).toBe('test');
  });

  it('still rejects an empty DATABASE_URL in Worker mode', () => {
    expect(() =>
      parseEnv({ ...WORKER_SOURCE, DATABASE_URL: '' }, workerMode),
    ).toThrow(/DATABASE_URL/);
  });

  it('keeps production checks enforced in Worker mode', () => {
    expect(() =>
      parseEnv(
        { ...PRODUCTION_SOURCE, BETTER_AUTH_SECRET: undefined },
        workerMode,
      ),
    ).toThrow(/BETTER_AUTH_SECRET is required in production/);

    expect(() =>
      parseEnv({ ...PRODUCTION_SOURCE, API_EXPOSE_DOCS: 'true' }, workerMode),
    ).toThrow(/API_EXPOSE_DOCS must be false in production/);

    expect(() =>
      parseEnv({ ...PRODUCTION_SOURCE, CORS_ORIGINS: '*' }, workerMode),
    ).toThrow(/CORS_ORIGINS must not be "\*"/);

    const env = parseEnv({ ...PRODUCTION_SOURCE }, workerMode);
    expect(env.NODE_ENV).toBe('production');
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('keeps production checks enforced in default (Node) mode', () => {
    const source = {
      ...PRODUCTION_SOURCE,
      DATABASE_URL: 'postgresql://localhost:5432/wervi_test',
    };

    expect(() =>
      parseEnv({ ...source, BETTER_AUTH_SECRET: undefined }),
    ).toThrow(/BETTER_AUTH_SECRET is required in production/);

    expect(parseEnv(source).DATABASE_URL).toBe(
      'postgresql://localhost:5432/wervi_test',
    );
  });
});
