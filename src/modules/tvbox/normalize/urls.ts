/*
 * TVBox 配置相对地址还原为来源站点的绝对地址（S4-11 自 src/tvbox.js 原样移出）。
 * 字段集合（TVBOX_URL_FIELDS / TVBOX_PATH_FIELDS）与正则边界（扩展名大小写、
 * [?#] 后缀）是公开端点 /tvbox/<slug>.json 与资源导入的输出正确性契约。
 */
const TVBOX_URL_FIELDS = new Set<string>([
  'spider',
  'jar',
  'logo',
  'wallpaper',
  'url',
  'urls',
  'playUrl',
  'detailUrl',
  'searchUrl',
  'homeUrl',
  'categoryUrl',
  'siteUrl',
  'liveUrl',
  'epg',
  'icon',
  'img',
  'image',
  'pic',
  'picture',
  'poster',
  'background',
  'bg',
]);
const TVBOX_PATH_FIELDS = new Set<string>([
  'api',
  'ext',
  'json',
  'js',
  'py',
  'm3u8',
  'txt',
  'wasm',
]);
const TVBOX_RELATIVE_EXTENSION_RE =
  /\.(?:js|mjs|py|json|jar|txt|m3u8?|wasm|zip|css|html?|xml|png|jpe?g|gif|webp|svg|ico|bmp)(?:[?#].*)?$/i;

function isRelativePathValue(value: string): boolean {
  // ext 字段常被用来存 base64/hex 等内联数据，不能因为包含“/”就当成路径。
  if (value !== value.trim() || value.length > 2048) return false;
  return (
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('/') ||
    TVBOX_RELATIVE_EXTENSION_RE.test(value)
  );
}

/**
 * TVBox 配置文件被 Sub-Deck 重新托管后，客户端会把相对路径按 Sub-Deck 的地址
 * 解析；原站的 py/js/json/jar/logo 等文件并不存在。导入时和公开输出时都要把
 * 这些字段还原为来源站点的绝对地址，否则配置能在客户端加载，但站点解析失败。
 */
export function resolveRelativeTvboxUrls(
  config: Record<string, unknown>,
  baseUrl: string | undefined,
): number {
  let base: URL;
  try {
    base = new URL(String(baseUrl));
  } catch {
    return 0;
  }

  let resolved = 0;
  const resolve = (
    value: unknown,
    { requirePath = false }: { requirePath?: boolean } = {},
  ): unknown => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return value;
    if (requirePath && !isRelativePathValue(trimmed)) return value;
    try {
      const absolute = new URL(trimmed, base).href;
      if (absolute !== value) resolved += 1;
      return absolute;
    } catch {
      return value;
    }
  };

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    // 边界：value 已判定为非 null 对象；base 直接 Object.entries 后按字段集合回写。
    const record = value as Record<string, unknown>;

    for (const [key, raw] of Object.entries(record)) {
      if (typeof raw === 'string') {
        if (TVBOX_URL_FIELDS.has(key)) {
          record[key] = resolve(raw);
        } else if (TVBOX_PATH_FIELDS.has(key)) {
          record[key] = resolve(raw, { requirePath: true });
        }
        continue;
      }
      if (Array.isArray(raw) && TVBOX_URL_FIELDS.has(key)) {
        const mapped = raw.map((item) => (typeof item === 'string' ? resolve(item) : item));
        record[key] = mapped;
        for (const item of mapped) visit(item);
        continue;
      }
      visit(raw);
    }
  };

  visit(config);
  return resolved;
}
