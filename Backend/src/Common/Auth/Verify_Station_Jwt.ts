import type { JwtService } from '@nestjs/jwt';

export async function verifyStationJwt<T extends object>(jwt: JwtService, token: string, previousSecret?: string): Promise<T> {
  try {
    return await jwt.verifyAsync<T>(token);
  } catch (error) {
    if (!previousSecret) throw error;
    return jwt.verifyAsync<T>(token, { secret: previousSecret });
  }
}
