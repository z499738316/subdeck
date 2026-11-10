/*
 * 仅内存的访问密钥保险箱。非响应式、不进 Query/Zustand/localStorage/URL/日志。
 * api.ts 在响应进入缓存前把 accessToken 抽出存这里，页面永不拿到明文。
 */
const store = new Map<string, string>();

export const secretVault = {
  set(key: string, value: string): void {
    if (!value) return;
    store.set(key, value);
  },
  get(key: string): string | null {
    return store.get(key) ?? null;
  },
  has(key: string): boolean {
    return store.has(key);
  },
  delete(key: string): void {
    store.delete(key);
  },
  clear(): void {
    store.clear();
  },
  size(): number {
    return store.size;
  },
};

export function resourceSecretKey(id: number | string): string {
  return `resource:${id}`;
}

export function aggregateSecretKey(id: number | string): string {
  return `aggregate:${id}`;
}

/** 把 accessToken 从对象里剥离；返回浅拷贝，避免污染原响应。 */
export function stripAccessToken<T extends Record<string, unknown>>(
  value: T,
  vaultKey: string,
): Omit<T, 'accessToken'> {
  const { accessToken, ...rest } = value;
  if (typeof accessToken === 'string' && accessToken) {
    secretVault.set(vaultKey, accessToken);
  }
  return rest;
}
