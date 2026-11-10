const RETURN_KEY = 'subdeck:return-hash';

/** 只保留 hash 里的安全路径，剥离 query/fragment，避免把 token 等敏感值写入会话存储。 */
function sanitizeReturnHash(value: string | null): string | null {
  if (!value || !value.startsWith('#/')) return null;
  const path = value.slice(1).split(/[?#]/)[0];
  if (!path.startsWith('/') || path.startsWith('/login')) return null;
  return `#${path}`;
}

/** 只保存不含 query 的路径；登录后回到原页面。 */
export function saveReturnHash(hash: string): void {
  const safe = sanitizeReturnHash(hash);
  if (!safe) return;
  try {
    sessionStorage.setItem(RETURN_KEY, safe);
  } catch {
    /* 隐私模式下忽略 */
  }
}

export function readReturnHash(): string | null {
  try {
    return sanitizeReturnHash(sessionStorage.getItem(RETURN_KEY));
  } catch {
    return null;
  }
}

export function takeReturnHash(): string | null {
  const value = readReturnHash();
  try {
    sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* ignore */
  }
  return value;
}
