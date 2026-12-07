/**
 * 前端部署基路径归一化：Vite `base` 与 `import.meta.env.BASE_URL` 共用。
 * 空值回退 `/`；保证以 `/` 开头和结尾，供子路径反向代理构建使用。
 */
export function normalizeBasePath(value: string | undefined | null): string {
  const text = String(value ?? '').trim();
  if (!text || text === '/') return '/';
  const prefixed = text.startsWith('/') ? text : `/${text}`;
  const collapsed = prefixed.replace(/\/{2,}/g, '/');
  return collapsed.endsWith('/') ? collapsed : `${collapsed}/`;
}
