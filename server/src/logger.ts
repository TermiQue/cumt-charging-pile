import { config, LogLevelName } from './config';

const LEVEL_PRIORITY: Record<LogLevelName, number> = {
  TRACE: 0,
  DEBUG: 1,
  INFO: 2,
  WARN: 3,
  ERROR: 4,
  FATAL: 5,
};

function formatBeijingIso(date = new Date()): string {
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60000;
  const bj = new Date(utcMs + 8 * 3600000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return (
    `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())}` +
    `T${pad(bj.getHours())}:${pad(bj.getMinutes())}:${pad(bj.getSeconds())}.${pad(bj.getMilliseconds(), 3)}+08:00`
  );
}

export class Logger {
  private readonly scope: string;

  constructor(scope: string) {
    this.scope = scope;
  }

  private shouldLog(level: LogLevelName): boolean {
    const threshold = LEVEL_PRIORITY[config.logLevel] ?? LEVEL_PRIORITY.INFO;
    return LEVEL_PRIORITY[level] >= threshold;
  }

  private emit(level: LogLevelName, message: string, meta?: Record<string, unknown>): void {
    if (!this.shouldLog(level)) return;
    const ts = formatBeijingIso();
    const metaStr = meta && Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
    const line = `[${ts}] [${level.padEnd(5, ' ')}] [${this.scope}] ${message}${metaStr}`;
    if (level === 'ERROR' || level === 'FATAL') {
      console.error(line);
    } else if (level === 'WARN') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  trace(message: string, meta?: Record<string, unknown>): void {
    this.emit('TRACE', message, meta);
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.emit('DEBUG', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.emit('INFO', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.emit('WARN', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.emit('ERROR', message, meta);
  }

  fatal(message: string, meta?: Record<string, unknown>): void {
    this.emit('FATAL', message, meta);
  }
}

export function createLogger(scope: string): Logger {
  return new Logger(scope);
}
