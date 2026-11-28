import { isIP } from 'node:net';

/** Express accepts an address list. Never fall back to trusting a client-supplied hop. */
export function trustedProxy(value = process.env.TRUST_PROXY): false | string[] {
  if (!value?.trim() || value === '0') return false;
  const entries = value.split(',').map((entry) => entry.trim());
  for (const entry of entries) {
    const [address, prefix, extra] = entry.split('/');
    const version = isIP(address);
    if (!version || extra !== undefined ||
        (prefix !== undefined && (!/^\d{1,3}$/.test(prefix) || Number(prefix) < 1 ||
          Number(prefix) > (version === 4 ? 32 : 128)))) {
      throw new Error('TRUST_PROXY must contain trusted IP addresses or CIDRs');
    }
  }
  return entries;
}
