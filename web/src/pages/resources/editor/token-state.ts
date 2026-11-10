/*
 * 本地访问密钥状态修正：
 * 清除密钥后服务端不再回传旧 token（响应中的显式空串会由 sanitize 同步删除 vault 键），
 * 但列表缓存/在途响应可能在下一次 refetch 前短暂滞后。这里在同一页面进程内记录
 * “已确认清除”的资源，避免重新进入编辑器时把滞后的 vault 状态当成仍已设置；
 * 保存新密钥后解除标记。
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
