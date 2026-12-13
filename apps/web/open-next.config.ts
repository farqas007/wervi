import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * OpenNext Cloudflare adapter configuration.
 *
 * No incremental cache or revalidation queue is configured: every WERVI page
 * reads the request's session cookie (via `getServerSession`), so the app is
 * dynamic and runs on Cloudflare Workers Free without R2 or Durable Objects.
 */
export default defineCloudflareConfig();
