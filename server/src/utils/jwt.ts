import crypto from 'crypto';

const headerCache = new Map<string, string>();

function getEncodedHeader(typ: string): string {
  let cached = headerCache.get(typ);
  if (!cached) {
    cached = Buffer.from(JSON.stringify({ alg: 'HS256', typ })).toString('base64url');
    headerCache.set(typ, cached);
  }
  return cached;
}

export function signHs256Jwt(
  payload: object,
  secret: string,
  typ = 'JWT'
): string {
  const headerB64 = getEncodedHeader(typ);
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${sig}`;
}

export function verifyHs256Jwt<T extends { exp?: number }>(
  token: string,
  secret: string
): T | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest();

  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as T;
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
