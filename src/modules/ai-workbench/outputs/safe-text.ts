/*
 * 产出引擎内容安全（Phase 3 批次 2，R10 / AC-04-4 / AC-15-1）：
 * - 用户派生值（对象名称 / 事件说明 / 审计目标名等）：剥 Cc+Cf 不可见字符 → 限长
 *   （默认 80 码点）→ 值级敏感样式命中整值替换为「（已省略）」（不整篇失败）→
 *   Markdown 中性化（全角替换 `[ ] ( ) < > ` 等，使链接 / 图片 / HTML / 代码围栏无法成立）；
 * - 整篇复扫：仅保留 LF 换行，凭据样式 / URL / IPv4 / 不可见字符任一残留即判定不安全
 *   （由引擎失败关闭，不截断不改写）；
 * - 复扫口径不低于既有 scanSensitive（不改其常量与词根），纯函数、无 IO。
 */
import { isInvisibleCodePoint, stripControlChars } from '../../../shared/version-redaction.js';
import { scanSensitive } from '../tools/projection.js';

const URL_SCHEME_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/i;
const IPV4_PATTERN =
  /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/;

const MD_REPLACEMENTS: Readonly<Record<string, string>> = Object.freeze({
  '\\': '＼',
  '[': '［',
  ']': '］',
  '(': '（',
  ')': '）',
  '<': '＜',
  '>': '＞',
  '`': '｀',
  '|': '｜',
  '*': '＊',
  _: '＿',
  '~': '～',
  '#': '＃',
  '@': '＠',
});

/** Markdown 中性化：替换可能构成链接 / 图片 / HTML / 代码围栏 / 表头的字符为全角。 */
export function neutralizeMarkdown(text: string): string {
  let out = '';
  for (const ch of text) out += MD_REPLACEMENTS[ch] ?? ch;
  return out;
}

/** 值级敏感样式判定（凭据 / 任意 scheme URL / IPv4）。 */
export function hasSensitiveStyle(text: string): boolean {
  if (!text) return false;
  if (URL_SCHEME_PATTERN.test(text)) return true;
  return scanSensitive({ value: text }).length > 0;
}

function truncateCodePoints(text: string, max: number): string {
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join('') : text;
}

/** 单行用户标签：剥不可见字符 → 压空白 → 限长 → 敏感样式整值省略 → Markdown 中性化。 */
export function safeLabel(raw: unknown, max = 80): string {
  const stripped = stripControlChars(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  const capped = truncateCodePoints(stripped, max);
  if (hasSensitiveStyle(capped)) return '（已省略）';
  return neutralizeMarkdown(capped);
}

/** 多行自由文本（事件说明 / 复盘条目）：仅保留 LF，其余不可见字符剥除。 */
function stripKeepLf(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\n') {
      out += ch;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if (isInvisibleCodePoint(code)) continue;
    out += ch;
  }
  return out;
}

/** 多行用户说明：剥控制（仅保留 LF）→ 限长 → 敏感样式整值省略 → Markdown 中性化。 */
export function safeBlock(raw: unknown, max = 500): string {
  const normalized = stripKeepLf(String(raw ?? ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .trim();
  const capped = truncateCodePoints(normalized, max);
  if (hasSensitiveStyle(capped)) return '（已省略）';
  return neutralizeMarkdown(capped);
}

/** 整篇复扫：存在凭据 / URL / IPv4 / 非 LF 不可见字符即不安全。 */
export function wholeContentUnsafe(content: string): boolean {
  if (hasSensitiveStyle(content)) return true;
  if (URL_SCHEME_PATTERN.test(content) || IPV4_PATTERN.test(content)) return true;
  for (const ch of content) {
    if (ch === '\n') continue;
    const code = ch.codePointAt(0) ?? 0;
    if (isInvisibleCodePoint(code)) return true;
  }
  return false;
}
