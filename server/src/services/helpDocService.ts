import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from '../config';

interface CachedHelpDoc {
  mtimeMs: number;
  sizeBytes: number;
  markdown: string;
  etag: string;
}

/**
 * help.md 帮助文档热加载与原子写入服务（缓存路径消除每次请求 4 次同步 existsSync，支持 ETag 协商与并发安全保存）
 */
class HelpDocService {
  private resolvedPath: string | null = null;
  private cachedDoc: CachedHelpDoc | null = null;

  private async resolvePath(): Promise<string> {
    if (this.resolvedPath) {
      return this.resolvedPath;
    }
    const candidates = [
      path.resolve(__dirname, '../../../help.md'),
      path.resolve(process.cwd(), 'help.md'),
      path.resolve(process.cwd(), '../help.md'),
      path.resolve(__dirname, '../../data/help.md'),
    ];
    for (const candidate of candidates) {
      try {
        await fs.promises.access(candidate);
        this.resolvedPath = candidate;
        return candidate;
      } catch {
        // try next candidate
      }
    }
    this.resolvedPath = candidates[0];
    return this.resolvedPath;
  }

  invalidateCache(): void {
    this.cachedDoc = null;
  }

  async getPublicDoc(): Promise<{ markdown: string; updatedAt: number; etag: string }> {
    const filePath = await this.resolvePath();
    const stat = await fs.promises.stat(filePath);
    if (!this.cachedDoc || this.cachedDoc.mtimeMs !== stat.mtimeMs) {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      this.cachedDoc = {
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        markdown: raw,
        etag: `W/"help-${Math.round(stat.mtimeMs)}-${stat.size}"`,
      };
    }
    return {
      markdown: this.cachedDoc.markdown,
      updatedAt: Math.round(this.cachedDoc.mtimeMs),
      etag: this.cachedDoc.etag,
    };
  }

  async getRawForAdmin(): Promise<{ markdown: string; updatedAt: number; sizeBytes: number }> {
    const filePath = await this.resolvePath();
    try {
      const [raw, stat] = await Promise.all([
        fs.promises.readFile(filePath, 'utf-8'),
        fs.promises.stat(filePath),
      ]);
      return {
        markdown: raw,
        updatedAt: Math.round(stat.mtimeMs),
        sizeBytes: stat.size,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { markdown: '', updatedAt: Date.now(), sizeBytes: 0 };
      }
      throw err;
    }
  }

  async saveFromAdmin(rawMarkdown: string): Promise<{ updatedAt: number; sizeBytes: number }> {
    const filePath = await this.resolvePath();
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

    try {
      await fs.promises.access(filePath);
      await fs.promises.mkdir(config.logging.dir, { recursive: true });
      await fs.promises.copyFile(filePath, path.join(config.logging.dir, 'help.md.bak'));
    } catch {
      // ignore missing source or backup failure
    }

    const normalized = rawMarkdown.endsWith('\n') ? rawMarkdown : `${rawMarkdown}\n`;
    const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    await fs.promises.writeFile(tmpPath, normalized, 'utf-8');
    await fs.promises.rename(tmpPath, filePath);

    this.invalidateCache();
    const stat = await fs.promises.stat(filePath);
    return {
      updatedAt: Math.round(stat.mtimeMs),
      sizeBytes: stat.size,
    };
  }
}

export const helpDocService = new HelpDocService();
