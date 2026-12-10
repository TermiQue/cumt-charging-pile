import { AsyncLocalStorage } from 'async_hooks';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { config, LogLevelName } from './config';

export const LEVEL_PRIORITY: Record<LogLevelName, number> = {
  TRACE: 0,
  DEBUG: 1,
  INFO: 2,
  WARN: 3,
  ERROR: 4,
  FATAL: 5,
};

const VALID_LEVELS = new Set<string>(Object.keys(LEVEL_PRIORITY));

export interface RequestLogContext {
  reqId: string;
  ip?: string;
  method?: string;
  path?: string;
  userId?: number;
}

export interface StructuredLogEntry {
  ts: string;
  epochMs: number;
  level: LogLevelName;
  scope: string;
  msg: string;
  reqId?: string;
  userId?: number;
  ip?: string;
  meta?: Record<string, unknown>;
}

export interface LogQueryOptions {
  stream?: 'app' | 'error';
  date?: string;
  minLevel?: LogLevelName;
  scope?: string;
  reqId?: string;
  userId?: number;
  keyword?: string;
  limit?: number;
}

export interface LogFileStatItem {
  name: string;
  stream: 'app' | 'error' | 'other';
  sizeBytes: number;
  updatedAt: string;
}

const requestContextStorage = new AsyncLocalStorage<RequestLogContext>();

let runtimeLogLevel: LogLevelName = VALID_LEVELS.has(config.logLevel)
  ? config.logLevel
  : 'INFO';
let reqSeq = 0;

export function parseLogLevel(raw: unknown): LogLevelName | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return VALID_LEVELS.has(upper) ? (upper as LogLevelName) : null;
}

export function getRuntimeLogLevel(): LogLevelName {
  return runtimeLogLevel;
}

export function setRuntimeLogLevel(next: LogLevelName): void {
  runtimeLogLevel = next;
}

export function generateRequestId(incomingHeader?: unknown): string {
  if (typeof incomingHeader === 'string') {
    const cleaned = incomingHeader.trim();
    if (/^[a-zA-Z0-9_-]{6,36}$/.test(cleaned)) {
      return cleaned;
    }
  }
  reqSeq = (reqSeq + 1) & 0xffff;
  const timePart = (Date.now() & 0xfffff).toString(36).padStart(4, '0');
  const seqPart = reqSeq.toString(16).padStart(4, '0');
  const randPart = crypto.randomBytes(2).toString('hex');
  return `${timePart}${seqPart}${randPart}`;
}

export function runWithLogContext<T>(ctx: RequestLogContext, fn: () => T): T {
  return requestContextStorage.run(ctx, fn);
}

export function getLogContext(): RequestLogContext | undefined {
  return requestContextStorage.getStore();
}

export function setLogContextUser(userId: number): void {
  const store = requestContextStorage.getStore();
  if (store) {
    store.userId = userId;
  }
}

export function getBeijingDateParts(date = new Date()): {
  dateStr: string;
  isoStr: string;
} {
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60000;
  const bj = new Date(utcMs + 8 * 3600000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const dateStr = `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())}`;
  const isoStr =
    `${dateStr}T${pad(bj.getHours())}:${pad(bj.getMinutes())}:${pad(bj.getSeconds())}` +
    `.${pad(bj.getMilliseconds(), 3)}+08:00`;
  return { dateStr, isoStr };
}

export function maskEmailAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('***')) return trimmed;
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return trimmed;
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***${domain}`;
}

const REDACT_KEY_RE =
  /^(password|newpassword|currentpassword|passwordhash|pass|token|jwtsecret|statskey|adminkey|authorization|cookie|set-cookie|code|verificationcode|secret)$/i;
const EMAIL_KEY_RE = /^(email|to|useremail|recipient)$/i;

function sanitizeValue(
  val: unknown,
  keyName: string,
  depth: number,
  seen: WeakSet<object>
): unknown {
  if (val === null || val === undefined) return val;
  if (REDACT_KEY_RE.test(keyName)) {
    return '[REDACTED]';
  }
  if (typeof val === 'string') {
    if (EMAIL_KEY_RE.test(keyName)) {
      return maskEmailAddress(val);
    }
    return val.length > 1200 ? `${val.slice(0, 1200)}...[truncated]` : val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (typeof val === 'bigint') {
    return val.toString();
  }
  if (val instanceof Error) {
    const errObj: Record<string, unknown> = {
      name: val.name,
      message: val.message,
    };
    const maybeCode = (val as Error & { code?: unknown }).code;
    if (maybeCode !== undefined) {
      errObj.code = String(maybeCode);
    }
    if (val.stack) {
      errObj.stack = val.stack
        .split('\n')
        .slice(0, 8)
        .map((line) => line.trim())
        .join(' | ');
    }
    return errObj;
  }
  if (depth >= 4) {
    return '[MaxDepth]';
  }
  if (Array.isArray(val)) {
    const slice = val.slice(0, 30);
    return slice.map((item) => sanitizeValue(item, '', depth + 1, seen));
  }
  if (typeof val === 'object') {
    if (seen.has(val)) return '[Circular]';
    seen.add(val);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeValue(v, k, depth + 1, seen);
      }
    }
    return out;
  }
  return String(val);
}

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const keys = Object.keys(meta);
  if (keys.length === 0) return undefined;
  const seen = new WeakSet<object>();
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = meta[k];
    if (v !== undefined) {
      out[k] = sanitizeValue(v, k, 0, seen);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function formatLogEntryText(entry: StructuredLogEntry): string {
  const ctxTags: string[] = [];
  if (entry.reqId) ctxTags.push(`req=${entry.reqId}`);
  if (entry.userId !== undefined) ctxTags.push(`uid=${entry.userId}`);
  if (entry.ip && (!entry.meta || entry.meta.ip === undefined)) {
    ctxTags.push(`ip=${entry.ip}`);
  }
  const ctxPrefix = ctxTags.length > 0 ? ` [${ctxTags.join(' ')}]` : '';
  const metaStr =
    entry.meta && Object.keys(entry.meta).length > 0 ? ` ${JSON.stringify(entry.meta)}` : '';
  return `[${entry.ts}] [${entry.level.padEnd(5, ' ')}] [${entry.scope}]${ctxPrefix} ${entry.msg}${metaStr}`;
}

/**
 * 内存环形缓冲区 + 非阻塞按日与体积双轮转 NDJSON 持久化写入器
 */
class LogStorageEngine {
  private readonly ringCapacity = 600;
  private readonly ringBuffer: StructuredLogEntry[] = [];
  private dirReady = false;

  private activeDate = '';
  private appPartIndex = 0;
  private appBytes = 0;
  private appStream: fs.WriteStream | null = null;

  private errPartIndex = 0;
  private errBytes = 0;
  private errStream: fs.WriteStream | null = null;

  private lastPruneAt = 0;

  constructor() {
    if (config.logging.enableFile) {
      this.ensureLogDirectory();
      this.pruneExpiredFiles();
    }
  }

  private ensureLogDirectory(): boolean {
    if (this.dirReady) return true;
    try {
      fs.mkdirSync(config.logging.dir, { recursive: true });
      this.dirReady = true;
      return true;
    } catch (err) {
      console.error('[Logger] 创建日志目录失败:', err);
      return false;
    }
  }

  private resolveStreamFilePath(prefix: 'app' | 'error', dateStr: string, partIndex: number): string {
    const suffix = partIndex > 0 ? `.${partIndex}` : '';
    return path.join(config.logging.dir, `${prefix}-${dateStr}${suffix}.ndjson`);
  }

  private openRotatedStream(
    prefix: 'app' | 'error',
    dateStr: string,
    startPart = 0
  ): { stream: fs.WriteStream | null; partIndex: number; sizeBytes: number } {
    if (!this.ensureLogDirectory()) {
      return { stream: null, partIndex: 0, sizeBytes: 0 };
    }
    let part = startPart;
    while (part < 50) {
      const targetPath = this.resolveStreamFilePath(prefix, dateStr, part);
      let existingSize = 0;
      try {
        if (fs.existsSync(targetPath)) {
          existingSize = fs.statSync(targetPath).size;
        }
      } catch {
        existingSize = 0;
      }
      if (existingSize < config.logging.maxFileSizeBytes) {
        try {
          const ws = fs.createWriteStream(targetPath, { flags: 'a', encoding: 'utf8' });
          ws.on('error', (err) => {
            console.error(`[Logger] 写入 ${targetPath} 异常:`, err.message);
          });
          return { stream: ws, partIndex: part, sizeBytes: existingSize };
        } catch {
          return { stream: null, partIndex: part, sizeBytes: 0 };
        }
      }
      part += 1;
    }
    return { stream: null, partIndex: part, sizeBytes: 0 };
  }

  private ensureStreamsForDate(dateStr: string): void {
    if (this.activeDate !== dateStr) {
      this.closeStreams();
      this.activeDate = dateStr;

      const appOpened = this.openRotatedStream('app', dateStr, 0);
      this.appStream = appOpened.stream;
      this.appPartIndex = appOpened.partIndex;
      this.appBytes = appOpened.sizeBytes;

      const errOpened = this.openRotatedStream('error', dateStr, 0);
      this.errStream = errOpened.stream;
      this.errPartIndex = errOpened.partIndex;
      this.errBytes = errOpened.sizeBytes;

      if (Date.now() - this.lastPruneAt > 6 * 3600 * 1000) {
        this.pruneExpiredFiles();
      }
    }
  }

  record(entry: StructuredLogEntry, dateStr: string, syncFlush = false): void {
    this.ringBuffer.push(entry);
    if (this.ringBuffer.length > this.ringCapacity) {
      this.ringBuffer.shift();
    }

    if (!config.logging.enableFile) return;

    const line = JSON.stringify(entry) + '\n';
    const lineBytes = Buffer.byteLength(line, 'utf8');
    const isWarnOrAbove = LEVEL_PRIORITY[entry.level] >= LEVEL_PRIORITY.WARN;

    if (syncFlush) {
      if (this.ensureLogDirectory()) {
        try {
          fs.appendFileSync(this.resolveStreamFilePath('app', dateStr, this.appPartIndex), line);
          if (isWarnOrAbove) {
            fs.appendFileSync(
              this.resolveStreamFilePath('error', dateStr, this.errPartIndex),
              line
            );
          }
        } catch {
          // ignore sync flush error during fatal exit
        }
      }
      return;
    }

    this.ensureStreamsForDate(dateStr);

    if (this.appStream) {
      if (this.appBytes + lineBytes > config.logging.maxFileSizeBytes) {
        this.appStream.end();
        const next = this.openRotatedStream('app', dateStr, this.appPartIndex + 1);
        this.appStream = next.stream;
        this.appPartIndex = next.partIndex;
        this.appBytes = next.sizeBytes;
      }
      this.appStream?.write(line);
      this.appBytes += lineBytes;
    }

    if (isWarnOrAbove && this.errStream) {
      if (this.errBytes + lineBytes > config.logging.maxFileSizeBytes) {
        this.errStream.end();
        const next = this.openRotatedStream('error', dateStr, this.errPartIndex + 1);
        this.errStream = next.stream;
        this.errPartIndex = next.partIndex;
        this.errBytes = next.sizeBytes;
      }
      this.errStream?.write(line);
      this.errBytes += lineBytes;
    }
  }

  pruneExpiredFiles(): void {
    this.lastPruneAt = Date.now();
    if (!this.ensureLogDirectory()) return;

    fs.promises
      .readdir(config.logging.dir)
      .then(async (files) => {
        const now = Date.now();
        const appMaxAgeMs = config.logging.appRetentionDays * 86400 * 1000;
        const errMaxAgeMs = config.logging.errorRetentionDays * 86400 * 1000;

        for (const name of files) {
          if (!name.endsWith('.ndjson') && !name.endsWith('.log')) continue;
          const fullPath = path.join(config.logging.dir, name);
          try {
            const st = await fs.promises.stat(fullPath);
            const ageMs = now - st.mtimeMs;
            const maxAge = name.startsWith('error-') ? errMaxAgeMs : appMaxAgeMs;
            if (ageMs > maxAge) {
              await fs.promises.unlink(fullPath);
            }
          } catch {
            // ignore concurrent removal
          }
        }
      })
      .catch(() => {});
  }

  getRecentFromMemory(): StructuredLogEntry[] {
    return this.ringBuffer.slice();
  }

  async close(): Promise<void> {
    this.closeStreams();
  }

  private closeStreams(): void {
    if (this.appStream) {
      this.appStream.end();
      this.appStream = null;
    }
    if (this.errStream) {
      this.errStream.end();
      this.errStream = null;
    }
  }
}

const storageEngine = new LogStorageEngine();

export async function closeLogger(): Promise<void> {
  await storageEngine.close();
}

export async function listLogFilesSummary(): Promise<LogFileStatItem[]> {
  if (!config.logging.enableFile || !fs.existsSync(config.logging.dir)) {
    return [];
  }
  const names = await fs.promises.readdir(config.logging.dir);
  const out: LogFileStatItem[] = [];
  for (const name of names) {
    if (!name.endsWith('.ndjson') && !name.endsWith('.log')) continue;
    try {
      const st = await fs.promises.stat(path.join(config.logging.dir, name));
      out.push({
        name,
        stream: name.startsWith('error-')
          ? 'error'
          : name.startsWith('app-')
          ? 'app'
          : 'other',
        sizeBytes: st.size,
        updatedAt: getBeijingDateParts(st.mtime).isoStr,
      });
    } catch {
      // ignore
    }
  }
  out.sort((a, b) => b.name.localeCompare(a.name));
  return out;
}

function matchLogEntry(
  entry: StructuredLogEntry,
  minPriority: number,
  scopeSet: Set<string> | null,
  reqId: string,
  userId: number | undefined,
  keywordLower: string
): boolean {
  const pri = LEVEL_PRIORITY[entry.level] ?? 0;
  if (pri < minPriority) return false;
  if (scopeSet && !scopeSet.has(entry.scope.toLowerCase())) return false;
  if (reqId && entry.reqId !== reqId) return false;
  if (userId !== undefined && entry.userId !== userId) return false;
  if (keywordLower) {
    const hay =
      `${entry.msg} ${entry.scope} ${entry.reqId || ''} ${entry.ip || ''} ` +
      (entry.meta ? JSON.stringify(entry.meta) : '');
    if (!hay.toLowerCase().includes(keywordLower)) {
      return false;
    }
  }
  return true;
}

async function readTailNdjsonFile(filePath: string, maxBytes = 4 * 1024 * 1024): Promise<string[]> {
  try {
    const st = await fs.promises.stat(filePath);
    if (st.size === 0) return [];
    const readLen = Math.min(st.size, maxBytes);
    const startOffset = st.size - readLen;
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(readLen);
      const { bytesRead } = await fh.read(buf, 0, readLen, startOffset);
      const raw = buf.subarray(0, bytesRead).toString('utf8');
      const lines = raw.split('\n');
      if (startOffset > 0 && lines.length > 0) {
        // 丢弃截断的首行半截 JSON
        lines.shift();
      }
      return lines.filter((l) => l.trim().length > 0);
    } finally {
      await fh.close();
    }
  } catch {
    return [];
  }
}

export async function queryLogs(options: LogQueryOptions = {}): Promise<{
  entries: StructuredLogEntry[];
  source: string;
}> {
  const limit = Math.min(500, Math.max(1, Number(options.limit || 80)));
  const minLevel: LogLevelName = options.minLevel || 'INFO';
  const minPriority = LEVEL_PRIORITY[minLevel] ?? LEVEL_PRIORITY.INFO;
  const scopeSet = options.scope
    ? new Set(
        options.scope
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      )
    : null;
  const reqId = (options.reqId || '').trim();
  const userId =
    options.userId !== undefined && Number.isFinite(options.userId)
      ? Number(options.userId)
      : undefined;
  const keywordLower = (options.keyword || '').trim().toLowerCase();

  const preferredStream: 'app' | 'error' =
    options.stream || (minPriority >= LEVEL_PRIORITY.WARN ? 'error' : 'app');

  if (config.logging.enableFile && fs.existsSync(config.logging.dir)) {
    const explicitDate =
      options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date.trim())
        ? options.date.trim()
        : '';

    const allFiles = await fs.promises.readdir(config.logging.dir).catch(() => [] as string[]);
    const prefix = explicitDate
      ? `${preferredStream}-${explicitDate}`
      : `${preferredStream}-`;
    const matchedFiles = allFiles
      .filter((name) => name.startsWith(prefix) && name.endsWith('.ndjson'))
      .sort();

    if (matchedFiles.length > 0 || explicitDate) {
      const collected: StructuredLogEntry[] = [];
      const usedFiles: string[] = [];
      for (let fIdx = matchedFiles.length - 1; fIdx >= 0 && collected.length < limit; fIdx--) {
        const fileName = matchedFiles[fIdx];
        const lines = await readTailNdjsonFile(path.join(config.logging.dir, fileName));
        let hitInFile = false;
        for (let i = lines.length - 1; i >= 0 && collected.length < limit; i--) {
          try {
            const parsed = JSON.parse(lines[i]) as StructuredLogEntry;
            if (matchLogEntry(parsed, minPriority, scopeSet, reqId, userId, keywordLower)) {
              collected.push(parsed);
              hitInFile = true;
            }
          } catch {
            // skip malformed line
          }
        }
        if (hitInFile) {
          usedFiles.push(fileName);
        }
      }
      collected.reverse();
      return {
        entries: collected,
        source:
          usedFiles.length > 0
            ? usedFiles.reverse().join(', ')
            : matchedFiles.length > 0
            ? matchedFiles[matchedFiles.length - 1]
            : `${preferredStream}-${explicitDate}.ndjson (not found)`,
      };
    }
  }

  // 内存环形缓冲区回退
  const mem = storageEngine.getRecentFromMemory();
  const matched: StructuredLogEntry[] = [];
  for (let i = mem.length - 1; i >= 0 && matched.length < limit; i--) {
    if (matchLogEntry(mem[i], minPriority, scopeSet, reqId, userId, keywordLower)) {
      matched.push(mem[i]);
    }
  }
  matched.reverse();
  return { entries: matched, source: 'memory-ring-buffer' };
}

export class Logger {
  private readonly scope: string;

  constructor(scope: string) {
    this.scope = scope;
  }

  private shouldLog(level: LogLevelName): boolean {
    const threshold = LEVEL_PRIORITY[runtimeLogLevel] ?? LEVEL_PRIORITY.INFO;
    return LEVEL_PRIORITY[level] >= threshold;
  }

  private emit(
    level: LogLevelName,
    message: string,
    meta?: Record<string, unknown>,
    syncFlush = false
  ): void {
    if (!this.shouldLog(level)) return;

    const now = new Date();
    const { dateStr, isoStr } = getBeijingDateParts(now);
    const ctx = requestContextStorage.getStore();
    const cleanMeta = sanitizeMeta(meta);

    const entry: StructuredLogEntry = {
      ts: isoStr,
      epochMs: now.getTime(),
      level,
      scope: this.scope,
      msg: message,
      ...(ctx?.reqId ? { reqId: ctx.reqId } : {}),
      ...(ctx?.userId !== undefined ? { userId: ctx.userId } : {}),
      ...(ctx?.ip ? { ip: ctx.ip } : {}),
      ...(cleanMeta ? { meta: cleanMeta } : {}),
    };

    const line = formatLogEntryText(entry);
    if (level === 'ERROR' || level === 'FATAL') {
      console.error(line);
    } else if (level === 'WARN') {
      console.warn(line);
    } else {
      console.log(line);
    }

    storageEngine.record(entry, dateStr, syncFlush);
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
    this.emit('FATAL', message, meta, true);
  }
}

export function createLogger(scope: string): Logger {
  return new Logger(scope);
}
