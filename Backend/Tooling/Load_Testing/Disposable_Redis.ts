import { createClient } from '@redis/client';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const image = 'redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe';

export async function startDisposableRedis() {
  const env = { ...process.env };
  delete env.DOCKER_CONTEXT;
  delete env.DOCKER_HOST;
  const explicitHost = process.env.DOCKER_HOST;
  const context = process.env.DOCKER_CONTEXT;
  const endpoint =
    (!context && explicitHost) ||
    (
      await exec(
        'docker',
        ['context', 'inspect', ...(context ? [context] : []), '--format', '{{.Endpoints.docker.Host}}'],
        {
          env,
          timeout: 10_000,
        },
      )
    ).stdout.trim();
  if (!endpoint.startsWith('unix:///')) throw new Error('The Redis fixture requires a local Docker Unix socket');

  const namespace = `vehicle-rate-${randomBytes(12).toString('hex')}`;
  const password = randomBytes(24).toString('hex');
  const docker = (args: string[], timeout = 15_000) => exec('docker', ['--host', endpoint, ...args], { env, timeout });
  let containerId: string | undefined;
  const close = async () => {
    if (!containerId) return;
    await docker(['rm', '-f', containerId]);
    containerId = undefined;
  };
  try {
    const started = await docker(
      [
        'run',
        '--rm',
        '--detach',
        '--name',
        namespace,
        '--publish',
        '127.0.0.1::6379',
        image,
        'redis-server',
        '--save',
        '',
        '--appendonly',
        'no',
        '--requirepass',
        password,
      ],
      180_000,
    );
    const id = started.stdout.trim();
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Invalid disposable Redis container identifier');
    containerId = id;
    const port = (await docker(['port', containerId, '6379/tcp'])).stdout.trim();
    if (!/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(port)) throw new Error('The Redis port is not on loopback');
    const url = `redis://:${password}@${port}`;
    const client = createClient({ url, socket: { connectTimeout: 250, reconnectStrategy: false } });
    client.on('error', () => undefined);

    try {
      const deadline = Date.now() + 4_000;
      for (;;) {
        try {
          await client.connect();
          await client.ping();
          return { url, namespace, close };
        } catch {
          if (Date.now() > deadline || client.isOpen) throw new Error('The Redis fixture did not become ready');
          await delay(100);
        }
      }
    } finally {
      if (client.isOpen) client.destroy();
    }
  } catch {
    await close();
    throw new Error('Could not start the authenticated disposable Redis fixture');
  }
}
