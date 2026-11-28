import { NextFunction, Request, Response } from 'express';
import { isIP } from 'node:net';

function normalizeIp(ip: string): string | undefined {
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6 || ip.includes('%')) return undefined;
  const normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (!mapped) return normalized;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function parseAllowedIps(csv: string, permitEmpty: boolean): ReadonlySet<string> {
  if (csv === '' && permitEmpty) return new Set();
  const addresses = csv.split(',').map((ip) => normalizeIp(ip.trim()));
  if (addresses.some((ip) => ip === undefined)) {
    throw new Error('PLATFORM_ALLOWED_IPS must list exact IP addresses');
  }
  return new Set(addresses as string[]);
}

/** Admin API is reachable only from explicitly allowed office, VPN, or gateway addresses. */
export function ipAllowlist(allowed: ReadonlySet<string>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (allowed.size === 0) return next();
    const ip = normalizeIp(req.ip ?? '');
    if (ip && allowed.has(ip)) return next();
    res.status(403).type('application/problem+json').json({ status: 403, code: 'IP_NOT_ALLOWED', title: 'FORBIDDEN', detail: 'Not allowed' });
  };
}
