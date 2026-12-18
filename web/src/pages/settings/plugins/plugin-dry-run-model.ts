export const PLUGIN_DRY_RUN_MAX_BYTES = 262144;
export const DRY_RUN_TOO_LARGE_ERROR = '样例内容超过 256 KiB 上限';
export const PREVIEW_MAX_BYTES = 65536;
export const PREVIEW_MAX_LINES = 400;

export const DRY_RUN_FORMATS = [
  'proxy-list',
  'proxy-sing-box',
  'proxy-adguard',
  'replacerule-legado',
  'tocrule-legado',
] as const;
export type DryRunFormat = (typeof DRY_RUN_FORMATS)[number];

export const DRY_RUN_CONTENT_TYPES = ['text/plain', 'text/yaml', 'application/json'] as const;
export type DryRunContentType = (typeof DRY_RUN_CONTENT_TYPES)[number];

export const FORMAT_LABELS: Record<DryRunFormat, string> = {
  'proxy-list': '代理规则 · 文本',
  'proxy-sing-box': '代理规则 · sing-box',
  'proxy-adguard': '代理规则 · AdGuard',
  'replacerule-legado': '书源净化 · Legado',
  'tocrule-legado': '书源目录 · Legado',
};

export const CONTENT_TYPE_LABELS: Record<DryRunContentType, string> = {
  'text/plain': '纯文本',
  'text/yaml': 'YAML',
  'application/json': 'JSON',
};

const FORMAT_CONTENT_TYPES: Record<DryRunFormat, readonly DryRunContentType[]> = {
  'proxy-list': ['text/plain', 'text/yaml'],
  'proxy-sing-box': ['application/json'],
  'proxy-adguard': ['text/plain'],
  'replacerule-legado': ['application/json'],
  'tocrule-legado': ['application/json'],
};

const FORMAT_DEFAULT_CONTENT_TYPE: Record<DryRunFormat, DryRunContentType> = {
  'proxy-list': 'text/plain',
  'proxy-sing-box': 'application/json',
  'proxy-adguard': 'text/plain',
  'replacerule-legado': 'application/json',
  'tocrule-legado': 'application/json',
};

const FORMAT_RULE_TYPES: Record<DryRunFormat, 'proxy' | 'replacerule' | 'tocrule'> = {
  'proxy-list': 'proxy',
  'proxy-sing-box': 'proxy',
  'proxy-adguard': 'proxy',
  'replacerule-legado': 'replacerule',
  'tocrule-legado': 'tocrule',
};

export function contentTypesForFormat(format: DryRunFormat): readonly DryRunContentType[] {
  return FORMAT_CONTENT_TYPES[format];
}

export function defaultContentTypeForFormat(format: DryRunFormat): DryRunContentType {
  return FORMAT_DEFAULT_CONTENT_TYPE[format];
}

export function isContentTypeAllowed(format: DryRunFormat, value: string): boolean {
  return (FORMAT_CONTENT_TYPES[format] as readonly string[]).includes(value);
}

/** 切换输出格式时保留仍合法的内容类型，否则回落到新格式默认值。 */
export function resolveContentType(format: DryRunFormat, current: string): DryRunContentType {
  return isContentTypeAllowed(format, current)
    ? (current as DryRunContentType)
    : defaultContentTypeForFormat(format);
}

export function contentTypeHint(format: DryRunFormat): string {
  return format === 'proxy-list' ? '默认纯文本，可选 YAML' : '由输出格式决定';
}

export function ruleTypeForFormat(format: DryRunFormat): 'proxy' | 'replacerule' | 'tocrule' {
  return FORMAT_RULE_TYPES[format];
}

export function editorLanguageForContentType(
  contentType: DryRunContentType,
): 'json' | 'yaml' | 'text' {
  if (contentType === 'application/json') return 'json';
  if (contentType === 'text/yaml') return 'yaml';
  return 'text';
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function codePointUtf8Bytes(code: number): number {
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

export interface PreviewResult {
  text: string;
  truncated: boolean;
}

/** 预览截断：前 64 KiB 且不超过 400 行；按码点切分，不拆代理对/多字节字符。 */
export function truncatePreview(
  text: string,
  maxBytes = PREVIEW_MAX_BYTES,
  maxLines = PREVIEW_MAX_LINES,
): PreviewResult {
  let bytes = 0;
  let prefix = '';
  let cutByBytes = false;
  for (const char of text) {
    const size = codePointUtf8Bytes(char.codePointAt(0) ?? 0);
    if (bytes + size > maxBytes) {
      cutByBytes = true;
      break;
    }
    bytes += size;
    prefix += char;
  }
  const lines = prefix.split('\n');
  const effectiveLines = lines.length - (lines.at(-1) === '' ? 1 : 0);
  if (effectiveLines > maxLines) {
    return { text: lines.slice(0, maxLines).join('\n'), truncated: true };
  }
  return { text: prefix, truncated: cutByBytes };
}
