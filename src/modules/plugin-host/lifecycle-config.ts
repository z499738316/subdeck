/* L2 配置变更字段名计算（仅记录字段名，不记录值）。 */
import type { StoredConfig } from './config.js';

export function buildConfigDiff(before: StoredConfig, after: StoredConfig): string[] {
  const changed: string[] = [];
  const keys = new Set([
    ...Object.keys(before.values),
    ...Object.keys(after.values),
    ...Object.keys(before.secrets),
    ...Object.keys(after.secrets),
  ]);
  for (const key of keys) {
    const beforeValue = Object.hasOwn(before.values, key)
      ? before.values[key]
      : before.secrets[key];
    const afterValue = Object.hasOwn(after.values, key) ? after.values[key] : after.secrets[key];
    if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) changed.push(key);
  }
  return changed.sort();
}
