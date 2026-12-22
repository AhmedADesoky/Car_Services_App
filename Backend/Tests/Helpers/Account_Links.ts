import { randomBytes } from 'crypto';
import type { Test } from 'supertest';

type Agent = () => { post(url: string): Test };

const chosen = new Map<string, string>();

/**
 * New accounts no longer get a temporary password: they get a one-time link and choose their own password.
 * Tests finish that step through the public activation endpoint with the development link the API returns
 * outside production, and get back the password the person "chose". Same link -> same password.
 */
export async function activateLink(S: Agent, body: { invitation?: { devLink?: string }; devLink?: string; devActivationLink?: string }): Promise<string> {
  const link = body.invitation?.devLink ?? body.devLink ?? body.devActivationLink;
  if (!link) throw new Error('No development activation link in the response');
  const known = chosen.get(link);
  if (known) return known;
  const token = new URL(link).searchParams.get('token');
  const password = `Own-${randomBytes(4).toString('hex')}-Pass#26`;
  await S().post('/v1/public/invitations/activate').send({ token, password }).expect(200);
  chosen.set(link, password);
  return password;
}
