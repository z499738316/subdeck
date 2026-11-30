/*
 * 一次性链接跨路由内存暂存（2.6.6）：新建保存后 `navigate` 到编辑地址会重建
 * 页面组件，组件内 state 丢失。这里只在进程内存保留最近一次待展示链接，
 * 由编辑页首次挂载时消费；不写 URL/localStorage/sessionStorage，刷新即丢失。
 */
const pendingOneTimeLinks = new Map<string, string>();

export function stashOneTimeLink(name: string, link: string): void {
  const key = String(name || '').trim();
  if (!key || !link) return;
  pendingOneTimeLinks.set(key, link);
}

export function takeOneTimeLink(name: string): string {
  const key = String(name || '').trim();
  if (!key) return '';
  const link = pendingOneTimeLinks.get(key) || '';
  pendingOneTimeLinks.delete(key);
  return link;
}
