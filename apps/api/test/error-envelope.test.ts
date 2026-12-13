import { describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@wervi/shared';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../src/lib/errors.js';
import { notFoundEnvelope, toEnvelope } from '../src/lib/error-envelope.js';

const REQUEST_ID = 'req-00000000-0000-4000-8000-000000000000';

/** Pins the shared strict contract: no extra, missing, or mistyped fields. */
function expectValidEnvelope(envelope: ReturnType<typeof toEnvelope>): void {
  expect(errorResponseSchema.safeParse(envelope.body).success).toBe(true);
}

describe('notFoundEnvelope', () => {
  it('renders the 404 envelope and never logs', () => {
    const envelope = notFoundEnvelope('GET', '/does-not-exist', REQUEST_ID);

    expect(envelope.statusCode).toBe(404);
    expect(envelope.body).toEqual({
      error: {
        code: 'not_found',
        message: 'Route GET /does-not-exist does not exist',
        requestId: REQUEST_ID,
      },
    });
    expect(envelope.log).toBeNull();
    expectValidEnvelope(envelope);
  });
});

describe('toEnvelope without an AppError', () => {
  it('maps a Fastify validation error to 422 with normalized details', () => {
    const envelope = toEnvelope(
      {
        validation: [
          { instancePath: '/title', message: 'Required' },
          { path: ['body', 'skills', 0], message: 'Expected string' },
          { path: ['budget'] },
        ],
      },
      REQUEST_ID,
    );

    expect(envelope.statusCode).toBe(422);
    expect(envelope.body).toEqual({
      error: {
        code: 'validation_failed',
        message: 'Request validation failed',
        requestId: REQUEST_ID,
        details: [
          { path: '/title', message: 'Required' },
          { path: 'body.skills.0', message: 'Expected string' },
          { path: 'budget', message: 'Invalid value' },
        ],
      },
    });
    expect(envelope.log).toBeNull();
    expectValidEnvelope(envelope);
  });

  it('keeps an empty path when the issue carries neither path source', () => {
    const envelope = toEnvelope({ validation: [{ path: [] }] }, REQUEST_ID);

    expect(envelope.statusCode).toBe(422);
    expect(envelope.body.error.details).toEqual([
      { path: '', message: 'Invalid value' },
    ]);
    expectValidEnvelope(envelope);
  });

  it('maps a 429 status to the rate-limit envelope and never logs', () => {
    const envelope = toEnvelope({ statusCode: 429 }, REQUEST_ID);

    expect(envelope.statusCode).toBe(429);
    expect(envelope.body).toEqual({
      error: {
        code: 'rate_limited',
        message: 'Too many requests',
        requestId: REQUEST_ID,
      },
    });
    expect(envelope.log).toBeNull();
    expectValidEnvelope(envelope);
  });

  it('maps a 413 status to a bad_request envelope and never logs', () => {
    const envelope = toEnvelope({ statusCode: 413 }, REQUEST_ID);

    expect(envelope.statusCode).toBe(400);
    expect(envelope.body).toEqual({
      error: {
        code: 'bad_request',
        message: 'Request body is too large',
        requestId: REQUEST_ID,
      },
    });
    expect(envelope.log).toBeNull();
    expectValidEnvelope(envelope);
  });

  it('maps any other thrown value to an opaque 500 and logs it', () => {
    const error = new Error(
      'connect ECONNREFUSED postgres://user:secret@host:5432/db',
    );
    const envelope = toEnvelope(error, REQUEST_ID);

    expect(envelope.statusCode).toBe(500);
    expect(envelope.body).toEqual({
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred',
        requestId: REQUEST_ID,
      },
    });
    // The driver message must never reach the client body.
    expect(JSON.stringify(envelope.body)).not.toContain('secret');
    expect(envelope.log).toEqual({
      level: 'error',
      message: 'unhandled error',
      payload: { err: error },
    });
    expectValidEnvelope(envelope);
  });

  it('treats a bare 500 status as unexpected, not as a mapped AppError', () => {
    const envelope = toEnvelope({ statusCode: 500 }, REQUEST_ID);

    expect(envelope.statusCode).toBe(500);
    expect(envelope.body.error.code).toBe('internal_error');
    expect(envelope.body.error.message).toBe('An unexpected error occurred');
    expect(envelope.log?.message).toBe('unhandled error');
    expectValidEnvelope(envelope);
  });
});

describe('toEnvelope with an AppError', () => {
  it('uses the error status/code/message and warns for 4xx', () => {
    const error = new UnauthorizedError('Not signed in');
    const envelope = toEnvelope(error, REQUEST_ID);

    expect(envelope.statusCode).toBe(401);
    expect(envelope.body).toEqual({
      error: {
        code: 'unauthorized',
        message: 'Not signed in',
        requestId: REQUEST_ID,
      },
    });
    expect(envelope.log).toEqual({
      level: 'warn',
      message: 'request rejected',
      payload: { code: 'unauthorized', err: 'Not signed in' },
    });
    expectValidEnvelope(envelope);
  });

  it('omits the details key when the error carries none', () => {
    const envelope = toEnvelope(new ForbiddenError(), REQUEST_ID);

    expect(envelope.statusCode).toBe(403);
    expect('details' in envelope.body.error).toBe(false);
    expect(envelope.log).toEqual({
      level: 'warn',
      message: 'request rejected',
      payload: {
        code: 'forbidden',
        err: 'You do not have access to this resource',
      },
    });
    expectValidEnvelope(envelope);
  });

  it('includes validation details and still warns (422 < 500)', () => {
    const details = [{ path: 'body.email', message: 'Invalid email' }];
    const envelope = toEnvelope(
      new ValidationError('Request validation failed', details),
      REQUEST_ID,
    );

    expect(envelope.statusCode).toBe(422);
    expect(envelope.body.error.details).toEqual(details);
    expect(envelope.log?.level).toBe('warn');
    expectValidEnvelope(envelope);
  });

  it('uses the subclass code/message for conflict and not-found', () => {
    expect(
      toEnvelope(new ConflictError('Email taken'), REQUEST_ID).body.error,
    ).toEqual({
      code: 'conflict',
      message: 'Email taken',
      requestId: REQUEST_ID,
    });

    expect(toEnvelope(new NotFoundError('Job'), REQUEST_ID).body.error).toEqual(
      {
        code: 'not_found',
        message: 'Job was not found',
        requestId: REQUEST_ID,
      },
    );
  });

  it('errors (not warns) at and above the 500 boundary', () => {
    const error = new AppError('service_unavailable', 'Down for maintenance');
    const envelope = toEnvelope(error, REQUEST_ID);

    expect(envelope.statusCode).toBe(503);
    expect(envelope.log).toEqual({
      level: 'error',
      message: 'application error',
      payload: { err: error },
    });
    expectValidEnvelope(envelope);
  });
});
