import express from 'express';
import request from 'supertest';
import { trustedProxy } from '../../src/Common/Config/Trusted_Proxy';
import { dbSslOptions, isSafeDatabaseUrl, verifiedDatabaseOptions } from '../../src/Common/Database/Db_Ssl';
import { ipAllowlist, parseAllowedIps } from '../../src/Platform/Common/Ip_Allowlist';

describe('database transport configuration', () => {
  const dsn = 'postgresql://app_rw:fixture@127.0.0.1:5432/fixture';

  it('uses certificate verification with the system trust store outside production', () => {
    const env = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'test';
      expect(verifiedDatabaseOptions(dsn, '').ssl).toEqual({ rejectUnauthorized: true });
    } finally {
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
    }
  });

  it.each(['sslmode=disable', 'sslmode=no-verify', 'sslrootcert=another', 'host=another', 'user=another',
    'options=-c%20role=another', 'application_name=a&application_name=b'])('rejects DSN override %s', (options) => {
    expect(isSafeDatabaseUrl(`${dsn}?${options}`)).toBe(false);
    expect(() => verifiedDatabaseOptions(`${dsn}?${options}`)).toThrow(/connection overrides/);
  });

  it('allows a single application name and requires an explicit production CA', () => {
    expect(isSafeDatabaseUrl(`${dsn}?application_name=fixture`)).toBe(true);
    const env = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(() => dbSslOptions('')).toThrow(/DB_SSL_CA_PATH is required/);
      expect(() => dbSslOptions('/invalid-fixture-ca-directory/ca.pem')).toThrow('DB_SSL_CA_PATH must point to a readable CA certificate');
    } finally {
      if (env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = env;
    }
  });
});

describe('proxy and Admin allowlist', () => {
  it.each(['1', 'true', 'invalid', '0.0.0.0/0', '127.0.0.1,', '2001:db8::/129'])('rejects invalid proxy trust %s', (value) => {
    expect(() => trustedProxy(value)).toThrow(/TRUST_PROXY/);
  });

  it.each([' ', ' , ', '127.0.0.1,invalid', '127.0.0.1/32'])('rejects malformed allowlist %s even with empty lists enabled', (value) => {
    expect(() => parseAllowedIps(value, true)).toThrow(/PLATFORM_ALLOWED_IPS/);
  });

  it('allows only explicit empty allowlist configuration and normalizes IPv4-mapped and IPv6 forms', () => {
    expect(() => parseAllowedIps('', false)).toThrow(/PLATFORM_ALLOWED_IPS/);
    expect([...parseAllowedIps('', true)]).toEqual([]);
    expect([...parseAllowedIps('::ffff:127.0.0.1,2001:0db8::1', false)]).toEqual(['127.0.0.1', '2001:db8::1']);
  });

  it('ignores a forwarded allowed IP from an untrusted peer', async () => {
    const app = express();
    app.set('trust proxy', trustedProxy('192.0.2.1'));
    app.use(ipAllowlist(parseAllowedIps('198.51.100.42', false)));
    app.get('/', (_request, response) => response.sendStatus(200));
    await request(app).get('/').set('X-Forwarded-For', '198.51.100.42').expect(403);
  });

  it('accepts the forwarded IP only through a named trusted peer', async () => {
    const app = express();
    app.set('trust proxy', trustedProxy('127.0.0.1/32'));
    app.use(ipAllowlist(parseAllowedIps('198.51.100.42', false)));
    app.get('/', (_request, response) => response.sendStatus(200));
    await request(app).get('/').set('X-Forwarded-For', '198.51.100.42').expect(200);
    await request(app).get('/').set('X-Forwarded-For', '198.51.100.99').expect(403);
  });
});
