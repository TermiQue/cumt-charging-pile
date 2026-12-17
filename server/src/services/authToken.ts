import crypto from 'crypto';
import { config } from '../config';
import { signHs256Jwt, verifyHs256Jwt } from '../utils/jwt';

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_COST, r: 8, p: 1 },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      }
    );
  });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length === 0 || expected.length !== SCRYPT_KEYLEN) return false;

  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_COST, r: 8, p: 1 },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      }
    );
  });

  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface AuthTokenPayload {
  sub: number;
  email: string;
  iat: number;
  exp: number;
}

export function signAuthToken(user: { id: number; email: string }): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + Math.max(1, config.auth.tokenExpiresDays) * 86400;
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    iat: nowSec,
    exp: expSec,
  };
  return signHs256Jwt(payload, config.auth.jwtSecret, 'JWT');
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  const payload = verifyHs256Jwt<Partial<AuthTokenPayload>>(token, config.auth.jwtSecret);
  if (
    !payload ||
    typeof payload.sub !== 'number' ||
    typeof payload.email !== 'string' ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  ) {
    return null;
  }
  return payload as AuthTokenPayload;
}
