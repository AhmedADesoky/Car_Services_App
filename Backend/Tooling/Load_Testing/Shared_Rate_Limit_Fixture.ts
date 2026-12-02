import { Station_Throttle_Storage } from '../../src/Common/Rate_Limits/Station_Throttle_Storage';
import { startDisposableRedis } from './Disposable_Redis';

test('enforces shared tenant and IP budgets across two independent Redis connections', async () => {
  const redis = await startDisposableRedis();
  const originalUrl = process.env.STATION_RATE_LIMIT_REDIS_URL;
  const originalNamespace = process.env.STATION_RATE_LIMIT_NAMESPACE;
  process.env.STATION_RATE_LIMIT_REDIS_URL = redis.url;
  process.env.STATION_RATE_LIMIT_NAMESPACE = redis.namespace;
  const first = new Station_Throttle_Storage();
  const second = new Station_Throttle_Storage();

  try {
    await Promise.all([first.onModuleInit(), first.onModuleInit(), second.onModuleInit()]);
    const results = await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        (index % 2 === 0 ? first : second).increment('tenant-one', 30_000, 7, 0, 'tenant'),
      ),
    );
    expect(results.filter(({ isBlocked }) => !isBlocked)).toHaveLength(7);
    expect(await second.increment('tenant-two', 30_000, 7, 0, 'tenant')).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
    await first.increment('ip-bucket', 30_000, 1, 30_000, 'default');
    expect(await second.increment('ip-bucket', 30_000, 1, 30_000, 'default')).toMatchObject({
      totalHits: 2,
      isBlocked: true,
      timeToBlockExpire: 30,
    });
    expect(await first.increment('ip-bucket', 30_000, 1, 30_000, 'default')).toMatchObject({ isBlocked: true });
    await redis.close();
    await expect(first.increment('tenant-two', 30_000, 7, 0, 'tenant')).rejects.toMatchObject({
      code: 'RATE_LIMIT_UNAVAILABLE',
    });
  } finally {
    first.onApplicationShutdown();
    second.onApplicationShutdown();
    if (originalUrl === undefined) delete process.env.STATION_RATE_LIMIT_REDIS_URL;
    else process.env.STATION_RATE_LIMIT_REDIS_URL = originalUrl;
    if (originalNamespace === undefined) delete process.env.STATION_RATE_LIMIT_NAMESPACE;
    else process.env.STATION_RATE_LIMIT_NAMESPACE = originalNamespace;
    await redis.close().catch(() => undefined);
  }
}, 240_000);
