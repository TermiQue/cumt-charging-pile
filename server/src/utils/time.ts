const BEIJING_OFFSET_MS = 8 * 3600 * 1000;

function toBeijingUtcDate(date = new Date()): Date {
  return new Date(date.getTime() + BEIJING_OFFSET_MS);
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

export function getBeijingDateParts(date = new Date()): {
  dateStr: string;
  isoStr: string;
} {
  const bj = toBeijingUtcDate(date);
  const dateStr = `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`;
  const isoStr =
    `${dateStr}T${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}` +
    `.${pad(bj.getUTCMilliseconds(), 3)}+08:00`;
  return { dateStr, isoStr };
}

export function getBeijingDateKey(date = new Date()): string {
  const bj = toBeijingUtcDate(date);
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`;
}

export function extractBeijingTimeFeatures(date = new Date()): {
  dayOfWeek: number;
  hourOfDay: number;
  minuteOfDay: number;
} {
  const bj = toBeijingUtcDate(date);
  const jsDay = bj.getUTCDay(); // 0=Sun..6=Sat
  const dayOfWeek = jsDay === 0 ? 7 : jsDay; // 1=Mon..7=Sun
  const hourOfDay = bj.getUTCHours();
  const minuteOfDay = hourOfDay * 60 + bj.getUTCMinutes();
  return { dayOfWeek, hourOfDay, minuteOfDay };
}
