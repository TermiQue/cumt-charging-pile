import crypto from 'crypto';
import { config } from '../config';

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384;

function b64urlEncode(buf: Buffer): string {
  return buf.toString('base64url');
}

function b64urlDecode(str: string): Buffer {
  return Buffer.from(str, 'base64url');
}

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

export interface AuthTokenPayload {
  sub: number;
  email: string;
  iat: number;
  exp: number;
}

export function signAuthToken(user: { id: number; email: string }): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + Math.max(1, config.auth.tokenExpiresDays) * 86400;

  const headerB64 = b64urlEncode(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    iat: nowSec,
    exp: expSec,
  };
  const payloadB64 = b64urlEncode(Buffer.from(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto
    .createHmac('sha256', config.auth.jwtSecret)
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${sig}`;
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto
    .createHmac('sha256', config.auth.jwtSecret)
    .update(signingInput)
    .digest();

  let actualSig: Buffer;
  try {
    actualSig = b64urlDecode(sigB64);
  } catch {
    return null;
  }

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const payload = JSON.parse(b64urlDecode(payloadB64).toString('utf-8')) as AuthTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof payload.sub !== 'number' ||
      typeof payload.email !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
