import fp from 'fastify-plugin';
import type {
  FastifyPluginCallback,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import { notFoundEnvelope, toEnvelope } from '../lib/error-envelope.js';

/**
 * Converts anything thrown inside a handler into the single error envelope
 * defined in @wervi/shared. Unrecognised errors become an opaque
 * `internal_error` so stack traces and driver messages never reach a client.
 *
 * Classification and envelope construction live in
 * `../lib/error-envelope.ts` (framework-free, so the Worker entry point shares
 * exactly one implementation); this plugin only binds them to Fastify's
 * request logger and reply.
 */
export const errorHandlerPlugin: FastifyPluginCallback = fp((fastify) => {
  fastify.setNotFoundHandler((request, reply) => {
    const envelope = notFoundEnvelope(request.method, request.url, request.id);
    return reply.status(envelope.statusCode).send(envelope.body);
  });

  fastify.setErrorHandler(
    (error, request: FastifyRequest, reply: FastifyReply) => {
      const envelope = toEnvelope(error, request.id);

      if (envelope.log !== null) {
        const { level, message, payload } = envelope.log;
        if (level === 'error') {
          request.log.error(payload, message);
        } else {
          request.log.warn(payload, message);
        }
      }

      return reply.status(envelope.statusCode).send(envelope.body);
    },
  );
});
