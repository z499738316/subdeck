/*
 * 本地访问密钥状态修正：
 * 冻结层 sanitize 只在响应含非空 accessToken 时写入 vault，清除密钥后没有删除 API，
 * 会留下旧值。这里在同一页面进程内记录“已确认清除”的资源，避免重新进入编辑器时
 * 把 stale vault 当成仍已设置；新值保存后解除标记。
 */
const cleared = new Set<string>();

export function markTokenCleared(resourceId: number | string): void {
  cleared.add(String(resourceId));
}

export function markTokenSet(resourceId: number | string): void {
  cleared.delete(String(resourceId));
}

export function isTokenKnownCleared(resourceId: number | string): boolean {
  return cleared.has(String(resourceId));
}
