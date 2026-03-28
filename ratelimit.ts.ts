import { FastifyRequest, FastifyReply } from 'fastify';
import Redis from 'ioredis';
import { config } from '../config';
import { logger } from '../logging/logger';

// Initialize Redis connection
const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: false,
});

redis.on('error', (err) => logger.error({ err }, 'Redis connection error'));
redis.on('connect', () => logger.info('Connected to Redis for Rate Limiting & Caching'));

const WINDOW_SIZE_IN_SECONDS = 60;
const MAX_REQUESTS_PER_WINDOW = 100;

export async function rateLimit(request: FastifyRequest, reply: FastifyReply) {
  // Use user ID if authenticated, otherwise fallback to IP address
  const identifier = request.user ? JSON.stringify(request.user) : request.ip;
  const key = `rate-limit:${identifier}`;

  try {
    // Increment the counter for this key
    const currentRequests = await redis.incr(key);

    // If it's the first request in the window, set the expiry
    if (currentRequests === 1) {
      await redis.expire(key, WINDOW_SIZE_IN_SECONDS);
    }

    // Set standard rate limit headers
    reply.header('X-RateLimit-Limit', MAX_REQUESTS_PER_WINDOW);
    reply.header('X-RateLimit-Remaining', Math.max(0, MAX_REQUESTS_PER_WINDOW - currentRequests));

    if (currentRequests > MAX_REQUESTS_PER_WINDOW) {
      logger.warn({ ip: request.ip, identifier }, 'Rate limit exceeded');
      return reply.code(429).send({
        error: 'Too Many Requests',
        message: `Rate limit exceeded. Try again in ${WINDOW_SIZE_IN_SECONDS} seconds.`
      });
    }
  } catch (error) {
    // Fail open if Redis crashes so we don't bring down the whole gateway, 
    // but log the error loudly.
    logger.error({ err: error }, 'Rate limiter failed, bypassing limitation');
  }
}