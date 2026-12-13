import { z } from 'zod';

const toBoolean = (value: string): boolean => value === 'true' || value === '1';

const toList = (value: string): string[] =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

/** `CORS_ORIGINS=a,b` -> `['a','b']`, defaulting when unset. */
const listVar = (fallback: string) =>
  z.string().default(fallback).transform(toList);

/** Accepts `true|false|1|0`, defaulting when unset. */
const booleanVar = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback ? 'true' : 'false')
    .transform(toBoolean);

/**
 * The connection-URL field, defined once so the two contracts below differ
 * only in whether the field must be present.
 */
const databaseUrlField = z.string().min(1, 'DATABASE_URL is required');

/**
 * The shared environment contract with `DATABASE_URL` optional. This is
 * exactly what a Cloudflare Worker validates: its connection string arrives
 * through the `HYPERDRIVE` binding, so its environment has no `DATABASE_URL`
 * (one that *is* set — e.g. `.dev.vars` during local `wrangler dev` — is
 * still validated and parsed like any other value).
 */
const workerEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),

    SERVICE_NAME: z.string().min(1).default('wervi-api'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // Bind all interfaces by default so container/host networking (Render,
    // Docker, etc.) can reach the server; never 127.0.0.1.
    API_HOST: z.string().min(1).default('0.0.0.0'),
    // Hosting platforms (Render, Heroku, Fly.io) inject `PORT`. When present it
    // wins over API_PORT, so no production port is hardcoded. Locally (or when
    // the platform does not set PORT) the existing API_PORT behavior is kept,
    // defaulting to 4000 for development. The precedence is applied in
    // `parseEnv` so this schema stays a pure function of its input.
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    API_BASE_URL: z.url().default('http://localhost:4000'),
    CORS_ORIGINS: listVar('http://localhost:3000'),
    // Default off in production; the production-dependent default is resolved
    // in `parseEnv`, keeping the schema independent of `process.env`.
    API_EXPOSE_DOCS: booleanVar(true),
    API_BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1_048_576),
    API_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
    API_RATE_LIMIT_WINDOW_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(60_000),

    // Optional in the shared contract so a Hyperdrive-bound Worker can omit
    // it. Node re-requires it via `envSchema`, derived below with `safeExtend`.
    DATABASE_URL: databaseUrlField.optional(),
    DATABASE_SSL: z.enum(['require', 'disable']).default('require'),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().max(100).default(10),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(15_000),

    // Better Auth. `BETTER_AUTH_SECRET` is optional in development where an
    // ephemeral secret is generated per boot; production requires a stable,
    // long-lived value so sessions survive restarts. `BETTER_AUTH_URL`
    // defaults to `API_BASE_URL` (used to build absolute callback URLs).
    BETTER_AUTH_SECRET: z.string().min(16).optional(),
    BETTER_AUTH_URL: z.url().optional(),
    BETTER_AUTH_TRUSTED_ORIGINS: listVar(''),
    // Session cookie SameSite policy. The default `lax` is right when the web
    // app and API share a registrable domain. Hosting suffixes like
    // `.onrender.com` are a *public* suffix, so `wervi-web.onrender.com` and
    // `wervi-api.onrender.com` are different sites: a Lax cookie would never be
    // sent across them. Set `none` to enable cross-site credentialed auth
    // (Secure still applies because the base URL is https).
    BETTER_AUTH_COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV !== 'production') {
      return;
    }
    if (value['CORS_ORIGINS'].includes('*')) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must not be "*" in production',
      });
    }
    if (value['API_EXPOSE_DOCS']) {
      ctx.addIssue({
        code: 'custom',
        path: ['API_EXPOSE_DOCS'],
        message: 'API_EXPOSE_DOCS must be false in production',
      });
    }
    if (value['BETTER_AUTH_SECRET'] === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['BETTER_AUTH_SECRET'],
        message: 'BETTER_AUTH_SECRET is required in production',
      });
    }
  });

/**
 * The Node/Fastify contract: identical to `workerEnvSchema` except that
 * `DATABASE_URL` is mandatory again, because the Node entry point builds its
 * Postgres pool from the environment. `safeExtend` — unlike `extend` or
 * `partial`, which refuse to touch a schema carrying refinements — overwrites
 * a single key while preserving the production checks above, so those checks
 * are defined in exactly one place and apply to both contracts.
 */
const envSchema = workerEnvSchema.safeExtend({
  DATABASE_URL: databaseUrlField,
});

export type Env = z.infer<typeof envSchema>;
/** `DATABASE_URL`-optional variant, validated for Workers on Hyperdrive. */
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export interface ParseEnvOptions {
  /**
   * Whether the source must provide `DATABASE_URL`.
   *
   * Defaults to `true`, which is what Node/Fastify needs to build its Postgres
   * pool. A Cloudflare Worker bound to Hyperdrive passes `false`: the
   * connection string arrives through the `HYPERDRIVE` binding, so its
   * environment legitimately has no `DATABASE_URL`.
   */
  requireDatabaseUrl?: boolean;
}

/**
 * Validates a raw environment source.
 *
 * Pure and side-effect free, so it can validate `process.env` in Node or a
 * Worker's bindings object without touching the filesystem. The two defaults
 * the schema cannot express from its own input live here: a platform-injected
 * `PORT` wins over `API_PORT`, and `API_EXPOSE_DOCS` defaults off only in
 * production. `DATABASE_URL` is required unless the caller opts out for a
 * Hyperdrive-bound Worker (see `ParseEnvOptions`).
 */
export function parseEnv(
  source: Record<string, string | undefined>,
  options: ParseEnvOptions & { requireDatabaseUrl: false },
): WorkerEnv;
export function parseEnv(
  source: Record<string, string | undefined>,
  options?: ParseEnvOptions,
): Env;
export function parseEnv(
  source: Record<string, string | undefined>,
  options: ParseEnvOptions = {},
): Env | WorkerEnv {
  const input: Record<string, string | undefined> = { ...source };

  if (input['PORT'] !== undefined) {
    input['API_PORT'] = input['PORT'];
  }
  if (input['API_EXPOSE_DOCS'] === undefined) {
    input['API_EXPOSE_DOCS'] =
      input['NODE_ENV'] === 'production' ? 'false' : 'true';
  }

  const schema =
    options.requireDatabaseUrl === false ? workerEnvSchema : envSchema;
  const result = schema.safeParse(input);

  if (!result.success) {
    const details = result.error.issues
      .map(
        (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`,
      )
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  return result.data;
}

let cached: Env | undefined;

/**
 * Validated process configuration.
 *
 * Parsed once and cached. A misconfigured deployment fails immediately at boot
 * with a readable message instead of surfacing as a confusing runtime error in
 * the middle of a user request.
 */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

export function isProduction(): boolean {
  return getEnv().NODE_ENV === 'production';
}
