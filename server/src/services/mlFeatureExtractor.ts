import crypto from 'crypto';
import { Request } from 'express';
import { config } from '../config';
import { pileRepository } from '../db/pileRepository';
import { BoundedLruCache } from '../utils/lruCache';

const HASH_SALT = `cumt_charging_ml_v1:${(config.auth.jwtSecret || 'default_salt').slice(0, 12)}`;

export const ML_DEFAULT_WEIGHTS: Record<string, number> = {
  launch_miniprogram: 5.0,
  pin_pile: 4.0,
  expand: 3.0,
  refresh_focus: 2.0,
  inspect_port: 1.5,
  map_group: 1.5,
  search_hit: 1.0,
  collapse_dwell: 0.5,
  unpin_pile: -1.5,
  switch_sort: 0,
  switch_campus: 0,
  switch_page: 0,
};

const ipHashCache = new BoundedLruCache<string, { ipHash: string; ipSubnetHash: string }>(2000);
const uaClassCache = new BoundedLruCache<
  string,
  {
    clientEnv: 'wechat' | 'alipay' | 'browser';
    deviceType: 'mobile' | 'tablet' | 'desktop';
    osFamily: string;
  }
>(1000);

function shortSaltedHash(input: string): string {
  if (!input) return '';
  return crypto.createHash('sha256').update(`${HASH_SALT}|${input}`).digest('hex').slice(0, 16);
}

export function hashIpAndSubnet(rawIp: string): { ipHash: string; ipSubnetHash: string } {
  const ip = (rawIp || '').replace(/^::ffff:/, '').trim();
  if (!ip || ip === 'unknown') {
    return { ipHash: '', ipSubnetHash: '' };
  }
  const cached = ipHashCache.get(ip);
  if (cached) return cached;

  let subnet = ip;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.');
    subnet = `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  } else if (ip.includes(':')) {
    const parts = ip.split(':').slice(0, 3);
    subnet = `${parts.join(':')}::/48`;
  }
  const result = {
    ipHash: shortSaltedHash(ip),
    ipSubnetHash: shortSaltedHash(subnet),
  };
  ipHashCache.set(ip, result);
  return result;
}

export function classifyUserAgent(rawUa: string): {
  clientEnv: 'wechat' | 'alipay' | 'browser';
  deviceType: 'mobile' | 'tablet' | 'desktop';
  osFamily: string;
} {
  const ua = rawUa || '';
  const cached = uaClassCache.get(ua);
  if (cached) return cached;

  const clientEnv: 'wechat' | 'alipay' | 'browser' = /MicroMessenger/i.test(ua)
    ? 'wechat'
    : /AlipayClient/i.test(ua)
    ? 'alipay'
    : 'browser';

  let osFamily = 'other';
  if (/HarmonyOS|ArkWeb/i.test(ua)) osFamily = 'harmony';
  else if (/iPhone|iPad|iPod|iOS/i.test(ua)) osFamily = 'ios';
  else if (/Android/i.test(ua)) osFamily = 'android';
  else if (/Macintosh|Mac OS X/i.test(ua)) osFamily = 'macos';
  else if (/Windows/i.test(ua)) osFamily = 'windows';
  else if (/Linux/i.test(ua)) osFamily = 'linux';

  let deviceType: 'mobile' | 'tablet' | 'desktop' = 'desktop';
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    deviceType = 'tablet';
  } else if (/Mobile|iPhone|iPod|Android|HarmonyOS/i.test(ua)) {
    deviceType = 'mobile';
  }

  const result = { clientEnv, deviceType, osFamily };
  uaClassCache.set(ua, result);
  return result;
}

export function sanitizeIdToken(raw: unknown, maxLen = 40): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().slice(0, maxLen);
  return /^[a-zA-Z0-9_.-]+$/.test(cleaned) ? cleaned : '';
}

export function clampFiniteInt(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function parseCoord(raw: unknown, limit: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.abs(n) > limit) return null;
  return Math.round(n * 1e6) / 1e6;
}

const QR_CARD_RE = /^\/api\/piles\/([0-9A-Za-z_-]+)\/qrcode-card\.png$/;
const QR_PNG_RE = /^\/api\/piles\/([0-9A-Za-z_-]+)\/qrcode\.png$/;
const PIN_MOVE_RE = /^\/api\/pins\/([0-9A-Za-z_-]+)\/move$/;
const PIN_ITEM_RE = /^\/api\/pins\/([0-9A-Za-z_-]+)$/;

export function normalizeEndpointPattern(reqPath: string): {
  endpoint: string;
  pathSuid: string | null;
} {
  // 高频静态路径快路径，跳过正则匹配
  if (reqPath.startsWith('/api/piles/') && reqPath.endsWith('.png')) {
    const qrCardMatch = reqPath.match(QR_CARD_RE);
    if (qrCardMatch) {
      return { endpoint: '/api/piles/:suid/qrcode-card.png', pathSuid: qrCardMatch[1] };
    }
    const qrPngMatch = reqPath.match(QR_PNG_RE);
    if (qrPngMatch) {
      return { endpoint: '/api/piles/:suid/qrcode.png', pathSuid: qrPngMatch[1] };
    }
  } else if (reqPath.startsWith('/api/pins/')) {
    const pinMoveMatch = reqPath.match(PIN_MOVE_RE);
    if (pinMoveMatch) {
      return { endpoint: '/api/pins/:suid/move', pathSuid: pinMoveMatch[1] };
    }
    const pinItemMatch = reqPath.match(PIN_ITEM_RE);
    if (pinItemMatch) {
      return { endpoint: '/api/pins/:suid', pathSuid: pinItemMatch[1] };
    }
  }
  return { endpoint: reqPath.slice(0, 96), pathSuid: null };
}

const SENSITIVE_PARAM_KEYS = new Set([
  'password',
  'newpassword',
  'currentpassword',
  'code',
  'token',
  'key',
  'email',
]);

export function extractSafeRequestParams(
  req: Request,
  fullPath: string,
  pathSuid: string | null
): {
  campusCode: string;
  sortMode: string;
  triggerType: string;
  hasGeo: number;
  userLat: number | null;
  userLng: number | null;
  geoAccuracyM: number | null;
  targetSuids: string[];
  paramsJson: string | null;
} {
  const headerCampus = typeof req.headers['x-campus'] === 'string' ? req.headers['x-campus'] : '';
  const headerSort =
    typeof req.headers['x-sort-mode'] === 'string' ? req.headers['x-sort-mode'] : '';
  const body =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const query = (req.query || {}) as Record<string, unknown>;

  const rawCampus = String(query.campus || body.campus || headerCampus || '')
    .trim()
    .toLowerCase();
  const campusCode = rawCampus === 'nh' || rawCampus === 'wc' ? rawCampus : '';

  const userLat = parseCoord(query.lat ?? body.userLat, 90);
  const userLng = parseCoord(query.lng ?? body.userLng, 180);
  const geoAccuracyM = clampFiniteInt(query.acc ?? body.geoAccuracyM, 0, 50000);
  const hasGeo = userLat !== null && userLng !== null ? 1 : 0;

  let sortMode = headerSort.trim().slice(0, 20);
  if (!sortMode && fullPath === '/api/piles') {
    sortMode = hasGeo ? 'distance' : 'alphabetical';
  }

  let triggerType = '';
  if (typeof body.trigger === 'string') {
    triggerType = body.trigger.trim().slice(0, 24);
  } else if (typeof body.action === 'string') {
    triggerType = body.action.trim().slice(0, 24);
  } else if (fullPath === '/api/piles') {
    triggerType = 'list_nodes';
  } else if (fullPath.endsWith('.png')) {
    triggerType = 'wechat_qr';
  } else if (fullPath === '/api/telemetry/events') {
    triggerType = 'behavior_batch';
  }

  const suidSet = new Set<string>();
  if (pathSuid && pileRepository.isValidSuid(pathSuid)) {
    suidSet.add(pathSuid);
  }
  if (typeof body.suid === 'string') {
    const clean = body.suid.trim();
    if (pileRepository.isValidSuid(clean)) suidSet.add(clean);
  }
  if (Array.isArray(body.suids)) {
    for (const s of body.suids) {
      if (typeof s === 'string') {
        const clean = s.trim();
        if (pileRepository.isValidSuid(clean)) {
          suidSet.add(clean);
          if (suidSet.size >= 25) break;
        }
      }
    }
  }

  const safeObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query)) {
    if (k === 'lat' || k === 'lng' || SENSITIVE_PARAM_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      safeObj[k] = typeof v === 'string' ? v.slice(0, 64) : v;
    }
  }

  if (fullPath === '/api/telemetry/events') {
    const evts = Array.isArray(body.events) ? body.events : [];
    safeObj.eventCount = evts.length;
  } else {
    for (const [k, v] of Object.entries(body)) {
      if (
        k === 'suids' ||
        k === 'suid' ||
        k === 'events' ||
        SENSITIVE_PARAM_KEYS.has(k.toLowerCase())
      ) {
        continue;
      }
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        safeObj[k] = typeof v === 'string' ? v.slice(0, 64) : v;
      }
    }
  }

  return {
    campusCode,
    sortMode,
    triggerType,
    hasGeo,
    userLat,
    userLng,
    geoAccuracyM,
    targetSuids: Array.from(suidSet),
    paramsJson: Object.keys(safeObj).length > 0 ? JSON.stringify(safeObj) : null,
  };
}
