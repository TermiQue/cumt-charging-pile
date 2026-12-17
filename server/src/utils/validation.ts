import crypto from 'crypto';
import { CampusPreference, SortModePreference, StartPageMode } from '../types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return (
    email.length >= 5 &&
    email.length <= 120 &&
    EMAIL_RE.test(email) &&
    !/[\r\n]/.test(email)
  );
}

export function timingSafeEqualText(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB) && a.length === b.length;
}

export function parseStartPage(raw: unknown): StartPageMode | undefined {
  return raw === 'home' || raw === 'map' ? raw : undefined;
}

export function parseSortPreference(raw: unknown): SortModePreference | undefined {
  return raw === 'distance' || raw === 'alphabetical' || raw === 'frequency' ? raw : undefined;
}

export function parseCampusPreference(raw: unknown): CampusPreference | undefined {
  return raw === 'distance' || raw === 'nh' || raw === 'wc' ? raw : undefined;
}

export function normalizeStartPage(raw: unknown): StartPageMode {
  return raw === 'map' ? 'map' : 'home';
}

export function normalizeSortPreference(raw: unknown): SortModePreference {
  return parseSortPreference(raw) ?? 'distance';
}

export function normalizeCampusPreference(raw: unknown): CampusPreference {
  return parseCampusPreference(raw) ?? 'distance';
}

export function parseBrokenPorts(raw: unknown, maxPort = 24): number[] {
  const items: unknown[] =
    typeof raw === 'string'
      ? raw.trim()
        ? raw.split(',')
        : []
      : Array.isArray(raw)
      ? raw
      : [];

  if (items.length === 0) return [];
  const nums = new Set<number>();
  for (const item of items) {
    const n = Number(typeof item === 'string' ? item.trim() : item);
    if (Number.isInteger(n) && n >= 1 && n <= maxPort) {
      nums.add(n);
    }
  }
  return Array.from(nums).sort((a, b) => a - b);
}

export function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}
