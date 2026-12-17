import fs from 'fs';
import path from 'path';
import { config, LogLevelName } from '../config';
import { getBeijingDateParts } from '../utils/time';
import {
  getRecentMemoryLogs,
  LEVEL_PRIORITY,
  LogFileStatItem,
  LogQueryOptions,
  StructuredLogEntry,
} from '../logger';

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

export async function listLogFilesSummary(): Promise<LogFileStatItem[]> {
  if (!config.logging.enableFile) {
    return [];
  }
  let names: string[];
  try {
    names = await fs.promises.readdir(config.logging.dir);
  } catch {
    return [];
  }

  const candidates = names.filter((n) => n.endsWith('.ndjson') || n.endsWith('.log'));
  const stats = await Promise.all(
    candidates.map(async (name): Promise<LogFileStatItem | null> => {
      try {
        const st = await fs.promises.stat(path.join(config.logging.dir, name));
        return {
          name,
          stream: name.startsWith('error-')
            ? 'error'
            : name.startsWith('app-')
            ? 'app'
            : 'other',
          sizeBytes: st.size,
          updatedAt: getBeijingDateParts(st.mtime).isoStr,
        };
      } catch {
        return null;
      }
    })
  );

  return stats
    .filter((item): item is LogFileStatItem => item !== null)
    .sort((a, b) => b.name.localeCompare(a.name));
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

  if (config.logging.enableFile) {
    const explicitDate =
      options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date.trim())
        ? options.date.trim()
        : '';

    const allFiles = await fs.promises.readdir(config.logging.dir).catch(() => null);
    if (allFiles) {
      const prefix = explicitDate
        ? `${preferredStream}-${explicitDate}`
        : `${preferredStream}-`;
      const matchedFiles = allFiles
        .filter((name) => name.startsWith(prefix) && name.endsWith('.ndjson'))
        .sort();

      if (matchedFiles.length > 0 || explicitDate) {
        const collected: StructuredLogEntry[] = [];
        const usedFiles: string[] = [];
        const userIdNeedle = userId !== undefined ? `"userId":${userId}` : '';

        for (let fIdx = matchedFiles.length - 1; fIdx >= 0 && collected.length < limit; fIdx--) {
          const fileName = matchedFiles[fIdx];
          const lines = await readTailNdjsonFile(path.join(config.logging.dir, fileName));
          let hitInFile = false;
          for (let i = lines.length - 1; i >= 0 && collected.length < limit; i--) {
            const rawLine = lines[i];
            // 原始文本预筛选：在 JSON.parse 前跳过绝大部分不匹配行，日志检索提速 10x+
            if (reqId && !rawLine.includes(reqId)) continue;
            if (userIdNeedle && !rawLine.includes(userIdNeedle)) continue;
            if (keywordLower && !rawLine.toLowerCase().includes(keywordLower)) continue;

            try {
              const parsed = JSON.parse(rawLine) as StructuredLogEntry;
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
  }

  // 内存环形缓冲区回退
  const mem = getRecentMemoryLogs();
  const matched: StructuredLogEntry[] = [];
  for (let i = mem.length - 1; i >= 0 && matched.length < limit; i--) {
    if (matchLogEntry(mem[i], minPriority, scopeSet, reqId, userId, keywordLower)) {
      matched.push(mem[i]);
    }
  }
  matched.reverse();
  return { entries: matched, source: 'memory-ring-buffer' };
}
