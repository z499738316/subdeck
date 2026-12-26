/**
 * SafeMarkdown 链接安全层（批次 4，M-R4 / M-R5 / T17-03）：
 * URL 用 WHATWG URL 构造器解析协议，仅放行 http/https；链接属性只出自代码；
 * 外链加防反向控制属性。拆分自 safe-markdown.tsx（只挪结构，不改行为）。
 */
import * as React from 'react';

/** 协议白名单（M-R4）：先解析协议再放行；其余一律降级为纯文本（不带 href）。 */
export function safeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed === '' || trimmed.length > 2_000) return null;
  // 控制字符、反斜杠与协议相对/相对地址一律降级（取舍 1）；
  // 控制字符类是协议清洗的有意使用（AC-09），禁用该处规则。
  // eslint-disable-next-line no-control-regex -- 协议清洗有意检测控制字符（AC-09）
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (/^[/\\]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

/** 解析链接目标；合法时返回 { href }，否则 null（降级文本）。 */
export interface LinkTarget {
  href: string;
}

export function resolveLinkTarget(rawUrl: string): LinkTarget | null {
  const href = safeHref(rawUrl);
  return href === null ? null : { href };
}

/** 渲染链接元素：属性只出自代码（M-R5），外链防反向控制（T17-03）。 */
export function renderLink(
  text: string,
  target: LinkTarget,
  keyPrefix: string,
): React.ReactElement {
  return (
    <a
      key={keyPrefix}
      href={target.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      title={target.href}
      className="underline underline-offset-2"
    >
      {text}
    </a>
  );
}
