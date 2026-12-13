import { config as loadEnv } from 'dotenv';

/**
 * Node-only environment loader for the API server.
 *
 * Imported for its side effect by the Node entry point (`main.ts`) so the
 * repository root `.env` is loaded before `getEnv()` reads `process.env`. It
 * must never be imported from Worker code: reading `.env` is a filesystem
 * access at module scope, which the Cloudflare Workers runtime forbids. A
 * Worker receives its configuration from bindings instead.
 */
loadEnv({ path: new URL('../../../.env', import.meta.url), quiet: true });
