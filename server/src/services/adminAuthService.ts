import crypto from 'crypto';
import fs from 'fs';
import { config, resolveSecretsFilePath } from '../config';
import { AppHttpError } from '../errors/AppHttpError';
import { createLogger } from '../logger';
import { signHs256Jwt, verifyHs256Jwt } from '../utils/jwt';
import { timingSafeEqualText } from '../utils/validation';
import { hashPassword, verifyPassword } from './authToken';

const log = createLogger('AdminAuth');

interface StoredAdminSecrets {
  username: string;
  passwordHash: string;
  jwtSecret: string;
  tokenVersion: number;
  updatedAt: string;
}

interface AdminTokenPayload {
  role: 'admin';
  username: string;
  ver: number;
  iat: number;
  exp: number;
}

const STAT_SYNC_COOLDOWN_MS = 2000;

class AdminAuthService {
  private cachedState: StoredAdminSecrets | null = null;
  private lastMtimeMs = -1;
  private lastStatCheckAt = 0;

  private loadOrSyncState(forceCheck = false): StoredAdminSecrets | null {
    const now = Date.now();
    // 2 秒内直接复用内存缓存，避免每次后台 API 请求都执行同步 statSync 磁盘系统调用
    if (!forceCheck && this.cachedState && now - this.lastStatCheckAt < STAT_SYNC_COOLDOWN_MS) {
      return this.cachedState;
    }
    this.lastStatCheckAt = now;

    const filePath = resolveSecretsFilePath();
    try {
      const stat = fs.statSync(filePath);
      if (this.cachedState && stat.mtimeMs === this.lastMtimeMs) {
        return this.cachedState;
      }

      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
      const adminBlock =
        raw.admin && typeof raw.admin === 'object'
          ? (raw.admin as Record<string, unknown>)
          : null;

      if (
        !adminBlock ||
        typeof adminBlock.username !== 'string' ||
        !adminBlock.username.trim() ||
        typeof adminBlock.passwordHash !== 'string' ||
        !adminBlock.passwordHash.startsWith('scrypt$')
      ) {
        return null;
      }

      const jwtSecret =
        typeof adminBlock.jwtSecret === 'string' && adminBlock.jwtSecret.length >= 32
          ? adminBlock.jwtSecret
          : crypto
              .createHash('sha256')
              .update(`${config.auth.jwtSecret}:admin_console_v1`)
              .digest('hex');

      const state: StoredAdminSecrets = {
        username: adminBlock.username.trim(),
        passwordHash: adminBlock.passwordHash.trim(),
        jwtSecret,
        tokenVersion:
          typeof adminBlock.tokenVersion === 'number' && Number.isFinite(adminBlock.tokenVersion)
            ? Math.max(1, Math.floor(adminBlock.tokenVersion))
            : 1,
        updatedAt:
          typeof adminBlock.updatedAt === 'string' && adminBlock.updatedAt
            ? adminBlock.updatedAt
            : new Date().toISOString(),
      };

      this.cachedState = state;
      this.lastMtimeMs = stat.mtimeMs;
      return state;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        log.error('读取管理员密钥配置失败', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return this.cachedState;
    }
  }

  private async persistAdminBlock(nextState: StoredAdminSecrets): Promise<void> {
    const filePath = resolveSecretsFilePath();
    let rootObj: Record<string, unknown> = {};
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      rootObj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      rootObj = {};
    }

    rootObj.admin = {
      username: nextState.username,
      passwordHash: nextState.passwordHash,
      jwtSecret: nextState.jwtSecret,
      tokenVersion: nextState.tokenVersion,
      updatedAt: nextState.updatedAt,
    };

    const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    await fs.promises.writeFile(tmpPath, JSON.stringify(rootObj, null, 2) + '\n', {
      encoding: 'utf-8',
      mode: 0o600,
    });
    await fs.promises.rename(tmpPath, filePath);

    const stat = await fs.promises.stat(filePath);
    this.cachedState = nextState;
    this.lastMtimeMs = stat.mtimeMs;
    this.lastStatCheckAt = Date.now();
  }

  private signToken(state: StoredAdminSecrets): { token: string; expiresAt: number } {
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + config.admin.sessionExpiresHours * 3600;
    const payload: AdminTokenPayload = {
      role: 'admin',
      username: state.username,
      ver: state.tokenVersion,
      iat: nowSec,
      exp: expSec,
    };
    return {
      token: signHs256Jwt(payload, state.jwtSecret, 'ADMIN_JWT'),
      expiresAt: expSec * 1000,
    };
  }

  verifyToken(token: string): { username: string; updatedAt: string } | null {
    const state = this.loadOrSyncState();
    if (!state || !token) return null;

    const payload = verifyHs256Jwt<Partial<AdminTokenPayload>>(token, state.jwtSecret);
    if (
      !payload ||
      payload.role !== 'admin' ||
      payload.username !== state.username ||
      payload.ver !== state.tokenVersion
    ) {
      return null;
    }

    return {
      username: state.username,
      updatedAt: state.updatedAt,
    };
  }

  async login(
    rawUsername: string,
    rawPassword: string
  ): Promise<{
    token: string;
    expiresAt: number;
    admin: { username: string; updatedAt: string };
  }> {
    const state = this.loadOrSyncState(true);
    if (!state) {
      throw new AppHttpError(503, '服务端尚未初始化管理员账号配置');
    }

    const username = rawUsername.trim();
    const userMatch = timingSafeEqualText(username, state.username);
    const pwMatch = await verifyPassword(rawPassword, state.passwordHash);

    if (!userMatch || !pwMatch) {
      log.warn('管理员登录失败：账号或密码不匹配', { attemptedUsername: username });
      throw new AppHttpError(401, '管理员账号或密码错误');
    }

    const signed = this.signToken(state);
    log.info('管理员登录成功', { username: state.username });
    return {
      ...signed,
      admin: {
        username: state.username,
        updatedAt: state.updatedAt,
      },
    };
  }

  async updateCredentials(input: {
    currentPassword: string;
    newUsername?: string;
    newPassword?: string;
  }): Promise<{
    token: string;
    expiresAt: number;
    admin: { username: string; updatedAt: string };
  }> {
    const state = this.loadOrSyncState(true);
    if (!state) {
      throw new AppHttpError(503, '服务端尚未初始化管理员账号配置');
    }

    const pwOk = await verifyPassword(input.currentPassword, state.passwordHash);
    if (!pwOk) {
      log.warn('管理员修改凭据失败：当前密码校验未通过', { username: state.username });
      throw new AppHttpError(400, '当前管理员密码不正确');
    }

    const nextUsername =
      typeof input.newUsername === 'string' && input.newUsername.trim()
        ? input.newUsername.trim()
        : state.username;

    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(nextUsername)) {
      throw new AppHttpError(400, '管理员账号需为 3～32 位字母、数字或 _ . -');
    }

    let nextPasswordHash = state.passwordHash;
    if (typeof input.newPassword === 'string' && input.newPassword.length > 0) {
      if (input.newPassword.length < 8 || input.newPassword.length > 72) {
        throw new AppHttpError(400, '新密码长度需在 8 到 72 位之间');
      }
      nextPasswordHash = await hashPassword(input.newPassword);
    }

    if (nextUsername === state.username && nextPasswordHash === state.passwordHash) {
      throw new AppHttpError(400, '未检测到账号或密码变更');
    }

    const nextState: StoredAdminSecrets = {
      username: nextUsername,
      passwordHash: nextPasswordHash,
      jwtSecret: state.jwtSecret,
      tokenVersion: state.tokenVersion + 1,
      updatedAt: new Date().toISOString(),
    };

    await this.persistAdminBlock(nextState);
    const signed = this.signToken(nextState);
    log.info('管理员账号凭据已更新并轮换会话版本号', {
      prevUsername: state.username,
      nextUsername: nextState.username,
      tokenVersion: nextState.tokenVersion,
    });

    return {
      ...signed,
      admin: {
        username: nextState.username,
        updatedAt: nextState.updatedAt,
      },
    };
  }
}

export const adminAuthService = new AdminAuthService();
