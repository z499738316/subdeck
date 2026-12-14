import type { PlatformDatabase } from '../../../types/db.js';

/*
 * B4 设置读写：绑定注入的 3.0 连接，使用 2.10.2 已有 settings 键名。
 * 不 import 旧 `src/db.js`/`src/settings.js`；事务语义与 B3a 设置存储一致。
 */
export interface SettingsStore {
  get(key: string, fallback?: unknown): unknown;
  set(key: string, value: unknown): void;
  transaction<T>(fn: () => T): T;
}

export function createSettingsStore(db: PlatformDatabase): SettingsStore {
  if (!db) throw new Error('createSettingsStore 需要 db');
  return {
    get(key, fallback = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? row.value : fallback;
    },
    set(key, value) {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(key, String(value));
    },
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 事务已回滚或连接已关闭时忽略。 */
        }
        throw error;
      }
    },
  };
}
