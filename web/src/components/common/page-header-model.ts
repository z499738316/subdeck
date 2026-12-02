import type * as React from 'react';

/**
 * 返回链接只拦截普通左键（R1）：Ctrl/Cmd/Shift/Alt 与中键保留浏览器默认行为，
 * 按 `to` 的静态 fallback 在新标签页打开，不做 history 返回。
 */
export function shouldInterceptBackClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}
