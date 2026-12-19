/* L2 插件页短期 token：仅内存、绑定插件与运行实例代际、TTL 300s、常量时间哈希查找。 */
import crypto from 'node:crypto';
import { TOKEN_TTL_MS } from './types.js';

export interface PageTokenRecord {
  pluginId: string;
  generation: number;
  expiresAtMs: number;
}

export interface PageTokenStore {
  issue(
    pluginId: string,
    generation: number,
  ): { token: string; expiresAt: string; expiresAtMs: number };
  verify(token: string): PageTokenRecord | null;
  invalidatePlugin(pluginId: string): void;
  invalidateAll(): void;
  size(): number;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createPageTokenStore(
  options: { clock?: () => number; ttlMs?: number } = {},
): PageTokenStore {
  const clock = options.clock || Date.now;
  const ttlMs = options.ttlMs ?? TOKEN_TTL_MS;
  const records = new Map<string, PageTokenRecord>();
  const prune = (): void => {
    const now = clock();
    for (const [hash, record] of records) {
      if (record.expiresAtMs <= now) records.delete(hash);
    }
  };
  return {
    issue(pluginId, generation) {
      prune();
      const token = crypto.randomBytes(32).toString('base64url');
      const expiresAtMs = clock() + ttlMs;
      records.set(hashToken(token), { pluginId, generation, expiresAtMs });
      return { token, expiresAt: new Date(expiresAtMs).toISOString(), expiresAtMs };
    },
    verify(token) {
      if (typeof token !== 'string' || token.length < 32 || token.length > 200) return null;
      prune();
      const record = records.get(hashToken(token));
      if (!record) return null;
      if (record.expiresAtMs <= clock()) {
        records.delete(hashToken(token));
        return null;
      }
      return { ...record };
    },
    invalidatePlugin(pluginId) {
      for (const [hash, record] of records) {
        if (record.pluginId === pluginId) records.delete(hash);
      }
    },
    invalidateAll() {
      records.clear();
    },
    size() {
      prune();
      return records.size;
    },
  };
}
