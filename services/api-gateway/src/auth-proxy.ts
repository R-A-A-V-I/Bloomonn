import replyFrom from '@fastify/reply-from';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CORRELATION_HEADER } from '@bloomonn/contracts';
import type { Logger } from '@bloomonn/observability';
import type { GatewayConfig } from './config.js';
import { AUTH_PREFIX } from './edge.js';
import { problem, sendProblem } from './problem.js';
import './state.js';

/** Headers a client must never be able to set for the upstream. */
const STRIPPED = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-real-ip',
  'x-tenant-id',
];

/**
 * Passes /v1/auth/* to identity's Better Auth HTTP API unchanged, streaming the body. The gateway
 * sets the forwarding headers itself from what it verified (client IP through the trusted proxy
 * list, the original host, the public scheme), so identity can rely on them.
 */
export async function registerAuthProxy(
  app: FastifyInstance,
  config: GatewayConfig,
  logger: Logger,
): Promise<void> {
  await app.register(async (scope) => {
    // Leave bodies unparsed so they stream to identity as sent (JSON, or SAML form posts).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
    await scope.register(replyFrom, {
      base: config.IDENTITY_AUTH_HTTP_URL,
      undici: { headersTimeout: 15_000, bodyTimeout: 30_000, connections: 64 },
    });

    const handler = async (request: FastifyRequest, reply: FastifyReply) => {
      const length = Number(request.headers['content-length'] ?? 0);
      if (request.headers['transfer-encoding'] !== undefined || length > config.MAX_BODY_BYTES) {
        return sendProblem(
          reply,
          problem('INVALID_ARGUMENT', 'Request body too large or not sized'),
          request.gateway.correlationId,
        );
      }
      return reply.from(request.url, {
        rewriteRequestHeaders: (original, headers) => {
          const next: Record<string, string | string[] | undefined> = Object.fromEntries(
            Object.entries(headers).filter(([name]) => !STRIPPED.includes(name.toLowerCase())),
          );
          const incoming = original as unknown as FastifyRequest;
          next['x-forwarded-host'] = incoming.host.toLowerCase();
          next['x-forwarded-proto'] = config.PUBLIC_SCHEME;
          next['x-forwarded-for'] = incoming.ip;
          next[CORRELATION_HEADER] = incoming.gateway.correlationId;
          return next;
        },
        onError: (replyOnError, { error }) => {
          logger.error(
            { err: error, correlationId: request.gateway.correlationId },
            'auth upstream failed',
          );
          void sendProblem(
            replyOnError as unknown as FastifyReply,
            problem('UNAVAILABLE', 'Sign-in is temporarily unavailable'),
            request.gateway.correlationId,
          );
        },
      });
    };
    scope.all(AUTH_PREFIX, handler);
    scope.all(`${AUTH_PREFIX}/*`, handler);
  });
}
