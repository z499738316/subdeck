/*
 * TVBox 多仓（urls）子项归一化（S4-11 自 src/tvbox.js 原样移出）。
 * 公开入口是 src/tvbox.js 的 normalizeTvboxMultiRepoUrls 与 buildTvboxConfig 的
 * CONFIG_DEPS 注入；本目录不反向引用根文件。
 */

/** 归一化后的多仓子项：url 为绝对地址；headers 只在同源时继承父级。 */
export type MultiRepoChild = { name: string; url: string; headers: Record<string, string> };

function childSourceName(rawName: unknown, urlValue: string, index: number): string {
  const provided = String(rawName ?? '')
    .trim()
    .slice(0, 80);
  if (provided) return provided;
  try {
    const parsed = new URL(urlValue);
    const last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    const base = last
      .replace(/\.(json|txt|ya?ml)$/i, '')
      .replace(/[._-]+/g, ' ')
      .trim();
    if (base) return base.slice(0, 80);
    if (parsed.hostname) return parsed.hostname.slice(0, 80);
  } catch {
    /* 使用下面的兜底名称 */
  }
  return `子源 ${index + 1}`;
}

/*
 * 多仓（urls）的子项在不同站点上有两种常见写法：字符串或 { name, url }。
 * name 是 TVBox 单资源的名称，url 是 TVBox 单资源地址；子地址支持相对路径，
 * 按多仓 JSON 的最终响应地址解析。
 */
function normalizeChildEntry(
  item: unknown,
  index: number,
  base: URL | null,
  seen: Set<string>,
  parentName: unknown,
  { parentHeaders, warnings }: { parentHeaders: Record<string, string>; warnings: string[] },
): MultiRepoChild | undefined {
  let rawUrl: unknown;
  let rawName: unknown = '';
  if (typeof item === 'string') {
    rawUrl = item;
  } else if (item && typeof item === 'object' && !Array.isArray(item)) {
    // 边界：子项为外部 JSON 对象，base 直接读取 url/name/title。
    const entry = item as Record<string, unknown>;
    rawUrl = entry.url;
    rawName = entry.name ?? entry.title ?? '';
  } else {
    warnings.push(`多仓「${parentName}」第 ${index + 1} 项格式无效，已跳过`);
    return;
  }

  if (!rawUrl) {
    warnings.push(`多仓「${parentName}」第 ${index + 1} 项缺少 URL，已跳过`);
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl).trim(), base || undefined);
  } catch {
    warnings.push(`多仓「${parentName}」第 ${index + 1} 项 URL 不合法，已跳过`);
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    warnings.push(`多仓「${parentName}」第 ${index + 1} 项只支持 http/https，已跳过`);
    return;
  }
  if (parsed.username || parsed.password) {
    warnings.push(`多仓「${parentName}」第 ${index + 1} 项 URL 不能包含账号密码，已跳过`);
    return;
  }
  parsed.hash = '';
  const url = parsed.href;
  if (seen.has(url)) {
    warnings.push(`多仓「${parentName}」第 ${index + 1} 项与前面的子源地址重复，已跳过`);
    return;
  }
  seen.add(url);

  // 同源单资源继承父级请求头；跨源时不继承，避免把鉴权信息发给其他站点。
  const headers = base && parsed.origin === base.origin ? { ...parentHeaders } : {};
  return {
    name: childSourceName(rawName, url, index),
    url,
    headers,
  };
}

function normalizeMultiRepoChildren(
  rawUrls: unknown,
  baseUrl: string | undefined,
  parentName: unknown,
  parentHeaders: Record<string, string>,
  warnings: string[],
): MultiRepoChild[] {
  const children: MultiRepoChild[] = [];
  const seen = new Set<string>();
  let base: URL | null;
  try {
    base = baseUrl ? new URL(baseUrl) : null;
  } catch {
    base = null;
  }

  // 边界：调用方按 isTvboxMultiRepo/Array.isArray 判定后传入数组；base 直接 entries()。
  for (const [index, item] of (rawUrls as unknown[]).entries()) {
    const child = normalizeChildEntry(item, index, base, seen, parentName, {
      parentHeaders,
      warnings,
    });
    if (child) children.push(child);
  }
  return children;
}

export { normalizeMultiRepoChildren };
