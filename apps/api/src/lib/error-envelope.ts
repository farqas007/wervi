import { type ErrorResponse, httpStatusByCode } from '@wervi/shared';
import { AppError } from './errors.js';

interface ValidationIssue {
  instancePath?: string;
  path?: (string | number | symbol)[];
  message?: string;
}

/**
 * The one logging action (if any) an envelope requires.
 *
 * `message` and `payload` are passed to the logger unchanged, so the Fastify
 * plugin and the Worker entry point can never disagree about what is logged
 * for a given error.
 */
export type ErrorLogDirective = {
  level: 'error' | 'warn';
  message: string;
  payload: Record<string, unknown>;
};

/** A classified error, ready to be sent as the shared error envelope. */
export interface ErrorEnvelope {
  statusCode: number;
  body: ErrorResponse;
  /** `null` for the branches the API deliberately does not log. */
  log: ErrorLogDirective | null;
}

/**
 * The `not_found` envelope for an unmatched route.
 *
 * Framework-free so both the Fastify not-found handler and the Worker
 * dispatch produce the same body (and the same request id source).
 */
export function notFoundEnvelope(
  method: string,
  url: string,
  requestId: string,
): ErrorEnvelope {
  return {
    statusCode: 404,
    body: {
      error: {
        code: 'not_found',
        message: `Route ${method} ${url} does not exist`,
        requestId,
      },
    },
    log: null,
  };
}

/**
 * Converts anything thrown inside a handler into the single error envelope
 * defined in @wervi/shared. Unrecognised errors become an opaque
 * `internal_error` so stack traces and driver messages never reach a client.
 *
 * Pure and framework-free: the caller owns logging (via the returned
 * directive) and the transport.
 */
export function toEnvelope(error: unknown, requestId: string): ErrorEnvelope {
  if (error instanceof AppError) {
    return {
      statusCode: error.statusCode,
      body: {
        error: {
          code: error.code,
          message: error.message,
          requestId,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      },
      log:
        error.statusCode >= 500
          ? {
              level: 'error',
              message: 'application error',
              payload: { err: error },
            }
          : {
              level: 'warn',
              message: 'request rejected',
              payload: { code: error.code, err: error.message },
            },
    };
  }

  if (isValidationError(error)) {
    return {
      statusCode: httpStatusByCode.validation_failed,
      body: {
        error: {
          code: 'validation_failed',
          message: 'Request validation failed',
          requestId,
          details: toDetails(error),
        },
      },
      log: null,
    };
  }

  if (isRateLimitError(error)) {
    return {
      statusCode: httpStatusByCode.rate_limited,
      body: {
        error: {
          code: 'rate_limited',
          message: 'Too many requests',
          requestId,
        },
      },
      log: null,
    };
  }

  if (isPayloadTooLarge(error)) {
    return {
      statusCode: httpStatusByCode.bad_request,
      body: {
        error: {
          code: 'bad_request',
          message: 'Request body is too large',
          requestId,
        },
      },
      log: null,
    };
  }

  return {
    statusCode: httpStatusByCode.internal_error,
    body: {
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred',
        requestId,
      },
    },
    log: {
      level: 'error',
      message: 'unhandled error',
      payload: { err: error },
    },
  };
}

function isValidationError(error: unknown): error is {
  validation: ValidationIssue[];
} {
  return (
    typeof error === 'object' &&
    error !== null &&
    'validation' in error &&
    Array.isArray(error.validation)
  );
}

function toDetails(error: { validation: ValidationIssue[] }): {
  path: string;
  message: string;
}[] {
  return error.validation.map((issue) => ({
    path:
      issue.instancePath ??
      (issue.path ?? []).map((segment) => String(segment)).join('.'),
    message: issue.message ?? 'Invalid value',
  }));
}

function isRateLimitError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { statusCode?: number }).statusCode === 429
  );
}

function isPayloadTooLarge(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { statusCode?: number }).statusCode === 413
  );
}
