import { HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { createClient } from '@redis/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Api_Error } from '../Errors/Problem_Json_Filter';

const Redis_Endpoint = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.hostname.length > 0 &&
    (url.protocol === 'rediss:' || (url.protocol === 'redis:' && process.env.NODE_ENV !== 'production')) &&
    (process.env.NODE_ENV !== 'production' || url.password.length > 0) &&
    !url.search &&
    !url.hash &&
    (url.pathname === '' || url.pathname === '/' || url.pathname === '/0')
  );
});
const Namespace = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);

// Use Redis time for the shared rolling window. The two keys share a cluster hash slot.
const Increment = `
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  local ttl, limit, block = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
  local remainingBlock = redis.call('PTTL', KEYS[2])
  if remainingBlock > 0 then
    return {limit + 1, remainingBlock, remainingBlock}
  end
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ttl)
  local hits = redis.call('ZCARD', KEYS[1])
  if hits >= limit then
    if block > 0 then
      redis.call('SET', KEYS[2], '1', 'PX', block)
      redis.call('DEL', KEYS[1])
      return {hits + 1, block, block}
    end
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    local wait = math.max(1, tonumber(oldest[2]) + ttl - now)
    return {hits + 1, wait, wait}
  end
  redis.call('ZADD', KEYS[1], now, ARGV[4])
  redis.call('PEXPIRE', KEYS[1], ttl)
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {hits + 1, tonumber(oldest[2]) + ttl - now, 0}
`;

const rateLimitUnavailable = () =>
  new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'RATE_LIMIT_UNAVAILABLE', 'Request limits are temporarily unavailable');

@Injectable()
export class Station_Throttle_Storage implements ThrottlerStorage {
  private readonly local = new ThrottlerStorageService();
  private readonly client?: ReturnType<typeof createClient>;
  private readonly namespace?: string;
  private connectedOnce = false;
  private connection?: Promise<void>;

  constructor() {
    const url = process.env.STATION_RATE_LIMIT_REDIS_URL;
    if (!url) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('Station rate limiting requires a TLS Redis endpoint in production');
      }
      return;
    }

    const endpoint = Redis_Endpoint.safeParse(url);
    const namespace = Namespace.safeParse(process.env.STATION_RATE_LIMIT_NAMESPACE);
    if (!endpoint.success || !namespace.success) {
      throw new Error('Invalid Station rate-limit Redis endpoint or namespace');
    }

    this.namespace = namespace.data;
    const socket = {
      connectTimeout: 1_000,
      reconnectStrategy: (attempt: number) => (this.connectedOnce ? Math.min(100 * (attempt + 1), 2_000) : false),
    };
    this.client = createClient({
      url: endpoint.data,
      disableOfflineQueue: true,
      commandsQueueMaxLength: 2_000,
      commandOptions: { timeout: 500, rejectInFlight: true },
      socket: endpoint.data.startsWith('rediss:') ? { ...socket, tls: true, rejectUnauthorized: true } : socket,
    });
    this.client.on('error', () => {
      // Connection errors can carry endpoint or credential data.
    });
  }

  onModuleInit(): Promise<void> {
    // Nest can expose the same storage under its module and the throttler token.
    return (this.connection ??= this.connectRedis());
  }

  private async connectRedis(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.connect();
      this.connectedOnce = true;
    } catch {
      throw new Error('Station rate-limit Redis connection failed');
    }
  }

  async increment(key: string, ttl: number, limit: number, blockDuration: number, name: string) {
    if (!this.client) return this.local.increment(key, ttl, limit, blockDuration, name);
    if (!this.client.isReady) throw rateLimitUnavailable();
    const prefix = `vehicle:station-rate:${this.namespace}:{${name}:${key}}`;

    try {
      const [totalHits, window, block] = (await this.client.eval(Increment, {
        keys: [`${prefix}:hits`, `${prefix}:block`],
        arguments: [String(ttl), String(limit), String(blockDuration), randomUUID()],
      })) as [number, number, number];
      return {
        totalHits,
        timeToExpire: Math.ceil(window / 1_000),
        isBlocked: block > 0,
        timeToBlockExpire: Math.ceil(block / 1_000),
      };
    } catch {
      throw rateLimitUnavailable();
    }
  }

  onApplicationShutdown(): void {
    this.local.onApplicationShutdown();
    if (this.client?.isOpen) this.client.destroy();
  }
}
