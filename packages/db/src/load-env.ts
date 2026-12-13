import { config as loadEnv } from 'dotenv';

/**
 * Node-only environment loader.
 *
 * Imported for its side effect by Node entry points (migrations, seed, the test
 * harness) so the repository root `.env` is available without every module
 * reaching for the filesystem itself. It must never be imported from Worker
 * code: reading `.env` is a filesystem access at module scope, which the
 * Cloudflare Workers runtime forbids. A Worker receives its configuration from
 * bindings instead.
 */
loadEnv({ path: new URL('../../../.env', import.meta.url), quiet: true });
