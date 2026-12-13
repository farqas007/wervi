import { describe, expect, it } from 'vitest';
import type { Role } from '@wervi/shared';
import {
  toAuthProxyRequestFromWeb,
  type AuthProxyRequest,
} from '../src/auth/dispatch.js';
import { requireRoleSession, requireSession } from '../src/auth/guards.js';
import type { AuthInstance } from '../src/auth/instance.js';
import { AppError } from '../src/lib/errors.js';

const USER_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const SESSION_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';
const CREATED_AT = '2026-01-01T00:00:00.000Z';
const EXPIRES_AT = '2026-02-01T00:00:00.000Z';

interface UserOverrides {
  roles?: Role[];
  status?: string | null;
  deletedAt?: string | null;
}

/** The raw `get-session` payload shape `dispatchAuth` hands back. */
function sessionPayload(overrides: UserOverrides = {}): unknown {
  return {
    session: {
      id: SESSION_ID,
      userId: USER_ID,
      expiresAt: EXPIRES_AT,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    user: {
      id: USER_ID,
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      emailVerified: true,
      roles: overrides.roles ?? ['client'],
      status: overrides.status === undefined ? 'active' : overrides.status,
      image: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      ...(overrides.deletedAt === undefined
        ? {}
        : { deletedAt: overrides.deletedAt }),
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A stand-in for the real Better Auth instance (only `handler` is used). */
function fakeAuth(
  respond: (request: Request) => Response | Promise<Response>,
): AuthInstance {
  return { handler: respond } as unknown as AuthInstance;
}

const PROXY: AuthProxyRequest = {
  method: 'GET',
  protocol: 'https',
  host: 'api.example.com',
  headers: { cookie: 'session_token=abc' },
  body: undefined,
};

/** Runs a guard expected to reject and returns the thrown value. */
async function captureError(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the guard to reject');
    },
    (error: unknown) => error,
  );
}

describe('requireSession', () => {
  it('resolves the mapped session for an active user', async () => {
    const auth = fakeAuth(() => jsonResponse(sessionPayload()));

    const session = await requireSession(auth, PROXY);

    expect(session.session.id).toBe(SESSION_ID);
    expect(session.user.id).toBe(USER_ID);
    expect(session.user.email).toBe('ada@example.com');
    expect(session.user.roles).toEqual(['client']);
  });

  it('rejects with unauthorized when Better Auth answers 401', async () => {
    const auth = fakeAuth(() => new Response('', { status: 401 }));

    const error = await captureError(requireSession(auth, PROXY));

    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'unauthorized', statusCode: 401 });
    expect((error as AppError).message).toBe('Not signed in');
  });

  it('rejects with unauthorized when the session body is JSON null', async () => {
    const auth = fakeAuth(() => jsonResponse(null));

    const error = await captureError(requireSession(auth, PROXY));

    expect(error).toMatchObject({ code: 'unauthorized', statusCode: 401 });
  });

  it('rejects with unauthorized when the user is soft-deleted', async () => {
    const auth = fakeAuth(() =>
      jsonResponse(sessionPayload({ deletedAt: CREATED_AT })),
    );

    const error = await captureError(requireSession(auth, PROXY));

    expect(error).toMatchObject({ code: 'unauthorized', statusCode: 401 });
  });

  it('rejects with forbidden when the account is not active', async () => {
    const auth = fakeAuth(() =>
      jsonResponse(sessionPayload({ status: 'suspended' })),
    );

    const error = await captureError(requireSession(auth, PROXY));

    expect(error).toMatchObject({ code: 'forbidden', statusCode: 403 });
    expect((error as AppError).message).toBe('Your account is not active');
  });
});

describe('requireRoleSession', () => {
  it('returns the session when the user holds a required role', async () => {
    const auth = fakeAuth(() =>
      jsonResponse(sessionPayload({ roles: ['client'] })),
    );

    const session = await requireRoleSession(auth, PROXY, ['client']);

    expect(session.user.roles).toEqual(['client']);
  });

  it('rejects with the generic forbidden envelope on a role mismatch', async () => {
    const auth = fakeAuth(() =>
      jsonResponse(sessionPayload({ roles: ['freelancer'] })),
    );

    const error = await captureError(
      requireRoleSession(auth, PROXY, ['client']),
    );

    expect(error).toMatchObject({ code: 'forbidden', statusCode: 403 });
    expect((error as AppError).message).toBe(
      'You do not have access to this resource',
    );
  });

  it('does not let admin implicitly satisfy a role-scoped route', async () => {
    const auth = fakeAuth(() =>
      jsonResponse(sessionPayload({ roles: ['admin'] })),
    );

    const error = await captureError(
      requireRoleSession(auth, PROXY, ['client']),
    );

    expect(error).toMatchObject({ code: 'forbidden', statusCode: 403 });
  });

  it('authenticates before authorizing: no session is unauthorized, not forbidden', async () => {
    const auth = fakeAuth(() => new Response('', { status: 401 }));

    const error = await captureError(
      requireRoleSession(auth, PROXY, ['client']),
    );

    expect(error).toMatchObject({ code: 'unauthorized', statusCode: 401 });
  });
});

describe('toAuthProxyRequestFromWeb', () => {
  it('maps method, origin parts, lowercased headers and an explicit body', () => {
    const proxy = toAuthProxyRequestFromWeb(
      new Request('https://api.example.com/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: 'a=1' },
      }),
      { email: 'ada@example.com' },
    );

    expect(proxy.method).toBe('POST');
    // URL.protocol keeps its trailing colon; the proxy shape does not.
    expect(proxy.protocol).toBe('https');
    expect(proxy.host).toBe('api.example.com');
    expect(proxy.headers['content-type']).toBe('application/json');
    expect(proxy.headers['cookie']).toBe('a=1');
    expect(proxy.body).toEqual({ email: 'ada@example.com' });
  });

  it('leaves the body undefined when none is supplied', () => {
    const proxy = toAuthProxyRequestFromWeb(
      new Request('https://api.example.com/health'),
    );

    expect(proxy.body).toBeUndefined();
    expect(proxy.headers).toEqual({});
  });

  it('drives the real dispatch path (forced GET, cookie kept, framing dropped)', async () => {
    let seen: Request | undefined;
    const auth = fakeAuth((request) => {
      seen = request;
      return jsonResponse(sessionPayload());
    });

    const session = await requireSession(
      auth,
      toAuthProxyRequestFromWeb(
        new Request('https://api.example.com/api/auth/get-session?x=1', {
          method: 'POST',
          headers: {
            cookie: 'session_token=abc',
            'content-length': '42',
            'x-custom': 'v',
          },
        }),
      ),
    );

    expect(session.user.id).toBe(USER_ID);
    // get-session always forces GET, drops the query and targets the auth path.
    expect(seen?.url).toBe('https://api.example.com/api/auth/get-session');
    expect(seen?.method).toBe('GET');
    expect(seen?.headers.get('cookie')).toBe('session_token=abc');
    expect(seen?.headers.get('x-custom')).toBe('v');
    expect(seen?.headers.has('content-length')).toBe(false);
  });
});
