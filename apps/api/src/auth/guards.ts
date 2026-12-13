import type { AuthSessionResponse, Role } from '@wervi/shared';
import { assertRole } from './authorization.js';
import type { AuthProxyRequest } from './dispatch.js';
import type { AuthInstance } from './instance.js';
import { getRequiredSession } from './session.js';

/**
 * Framework-free auth guards.
 *
 * Both entry points take the plain `AuthProxyRequest` shape rather than a
 * Fastify request, so the Fastify decorators in `../plugins/auth.ts` and the
 * (future) Cloudflare Worker dispatch share exactly one implementation of the
 * evaluation order: authentication first, role authorization second.
 */

/** Resolves the signed-in session every protected route requires, or throws. */
export { getRequiredSession as requireSession };

/**
 * Resolves the session exactly like `requireSession`, then enforces the role
 * gate on top of it.
 *
 * Order matters and is part of the contract: a caller with a missing or
 * unusable session gets `unauthorized`, never `forbidden` — the role check
 * only runs once an active session exists. A mismatch is always the generic
 * `forbidden` envelope, so a caller can never enumerate which role a route
 * requires (see `assertRole`).
 */
export async function requireRoleSession(
  auth: AuthInstance,
  request: AuthProxyRequest,
  roles: readonly Role[],
): Promise<AuthSessionResponse> {
  const session = await getRequiredSession(auth, request);
  assertRole(session.user, roles);
  return session;
}
