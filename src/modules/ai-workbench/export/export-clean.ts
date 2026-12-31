/*
 * 导出 / 反馈摘录统一清洗链（Phase 4 批 5，01 §4.5 / D-6 / 裁决 2 第 1–3、9、10 项）：
 * 正文顺序（冻结）：
 *   1) 归一行尾（CRLF/孤立 CR → LF）+ 删除不可见字符（保留 LF/TAB；U+2028/U+2029 → LF）；
 *   2) sanitizeString（既有；内部标记映射为 ••••）；
 *   3) 凭据样式 → ••••（复用 knowledge/builder.ts 导出的 CREDENTIAL_PATTERN，不加第四份）；
 *   4) 任意 scheme URL → [链接已脱敏] 与 IPv4 → [IP已脱敏]（复用 redactFreeText）+ `data:` 本地补规则；
 *   5) 受保护相对链接与令牌（复用 redactProtectedLinks）；
 *   6) 敏感根目录绝对路径 → [路径]（本地规则）；
 *   7) 整份文档由调用方 hasSensitiveResidue + 样式复扫（失败关闭）。
 * 围栏外动态串：同一清洗链 → 单行化（Unicode 空白收敛）→ 结构字符中和（在占位替换前，
 * 保留占位方括号可读形态）→ 空输出「（空）」。
 */
import {
  displayRedactionText,
  hasSensitiveResidue,
  isInvisibleCodePoint,
  sanitizeString,
} from '../../../shared/version-redaction.js';
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import { redactFreeText, redactProtectedLinks } from '../tools/projection.js';

export const EXPORT_PLACEHOLDERS = Object.freeze({
  credential: '••••',
  path: '[路径]',
  emptyDynamic: '（空）',
});

const CREDENTIAL_GLOBAL = new RegExp(CREDENTIAL_PATTERN.source, 'g');
const CREDENTIAL_TOKENS = ['-----BEGIN', 'Bearer', 'token=', 'pat_', 'spt_', 'hk_', 'sk-'];
const CREDENTIAL_STOP = /[ \t\r\n"'`，。；：！？、（）【】《》<>]/;
const DATA_LINK_PATTERN = /data:[^\s]*/gi;
const ABSOLUTE_PATH_PATTERN =
  /(?:\/(?:root|home|data|opt|etc|var|srv|tmp)(?:\/[^\s'"]*)?|[A-Za-z]:\\Users\\[^\s'"]*)/g;
const STRUCTURE_MAP: Readonly<Record<string, string>> = Object.freeze({
  '#': '＃',
  '<': '＜',
  '>': '＞',
  '|': '｜',
  '*': '＊',
  _: '＿',
  '[': '［',
  ']': '］',
  '~': '～',
});

/** 受控导出专用不可见码点扩展（不改共享全局 INVISIBLE_CODE_RANGES）：variation selectors、
 * 盲文空白、组合字素连接符与常见填充符——避免插入这些字符绕过凭据 / URL 复扫。 */
const EXPORT_EXTRA_INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = Object.freeze([
  [0x034f, 0x034f], // 组合字素连接符
  [0x115f, 0x1160], // 谚文填充符
  [0x180b, 0x180f], // 蒙文自由变体选择符
  [0x2065, 0x2065], // 未分配（默认不可见）
  [0x2800, 0x2800], // 盲文空白
  [0x3164, 0x3164], // 谚文填充符
  [0xfe00, 0xfe0f], // variation selectors
  [0xffa0, 0xffa0], // 半角谚文填充符
  [0xe0100, 0xe01ef], // variation selectors supplement
] as const);

/** 导出专用不可见判定：共享 Cc/Cf 集合 ∪ 导出扩展集合。 */
export function isExportInvisibleCodePoint(code: number): boolean {
  if (isInvisibleCodePoint(code)) return true;
  return EXPORT_EXTRA_INVISIBLE_RANGES.some(([start, end]) => code >= start && code <= end);
}

/** 第一步：归一行尾并删除不可见字符（保留 LF / TAB；U+2028 / U+2029 归一为 LF）。 */
export function normalizeAndStripInvisible(value: string): string {
  const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let out = '';
  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09) {
      out += ch;
      continue;
    }
    if (code === 0x2028 || code === 0x2029) {
      out += '\n';
      continue;
    }
    if (isExportInvisibleCodePoint(code)) continue;
    out += ch;
  }
  return out;
}

function credentialStartOf(matched: string, index: number): number {
  for (const token of CREDENTIAL_TOKENS) {
    const pos = matched.indexOf(token);
    if (pos >= 0) return index + pos;
  }
  return index;
}

/** 第三步：凭据样式 → ••••（按命中起点扩展到完整凭据 token / 私钥块末尾）。 */
export function redactCredentialStyles(value: string): string {
  CREDENTIAL_GLOBAL.lastIndex = 0;
  let out = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CREDENTIAL_GLOBAL.exec(value)) !== null) {
    const start = credentialStartOf(match[0], match.index);
    let end = match.index + match[0].length;
    if (match[0].includes('-----BEGIN')) {
      const endMarker = value.indexOf('-----END', end);
      if (endMarker >= 0) {
        const markerClose = value.indexOf('-----', endMarker + 5);
        end = markerClose >= 0 ? markerClose + 5 : value.length;
      } else {
        const lineEnd = value.indexOf('\n', end);
        end = lineEnd >= 0 ? lineEnd : value.length;
      }
    } else {
      while (end < value.length && !CREDENTIAL_STOP.test(value[end])) end += 1;
    }
    out += value.slice(lastIndex, start) + EXPORT_PLACEHOLDERS.credential;
    lastIndex = end;
    CREDENTIAL_GLOBAL.lastIndex = end;
  }
  out += value.slice(lastIndex);
  return out;
}

function redactDataLinks(value: string): string {
  return value.replace(DATA_LINK_PATTERN, '[链接已脱敏]');
}

function redactAbsolutePaths(value: string): string {
  return value.replace(ABSOLUTE_PATH_PATTERN, EXPORT_PLACEHOLDERS.path);
}

/** 正文第二步起（sanitizeString → 凭据 → URL/IPv4 → data: → 受保护链接 → 绝对路径）。 */
function cleanReplacementStages(value: string): string {
  const step2 = displayRedactionText(sanitizeString(value));
  const step3 = redactCredentialStyles(step2);
  const step4 = redactFreeText(step3);
  const step5 = redactDataLinks(step4);
  const step6 = redactProtectedLinks(step5);
  return redactAbsolutePaths(step6);
}

/** 正文清洗链（逐文本字段；顺序冻结）。 */
export function cleanExportText(raw: unknown): string {
  const step1 = normalizeAndStripInvisible(String(raw ?? ''));
  return cleanReplacementStages(step1);
}

function neutralizeStructure(line: string): string {
  let out = '';
  for (const ch of line) {
    if (ch === '`') continue;
    out += STRUCTURE_MAP[ch] ?? ch;
  }
  if (/^(?:[-+]|[0-9]+\.)/.test(out)) out = '\u3000' + out;
  return out;
}

/** 动态串预处理：第一步 → 单行化 → 结构中和。 */
function prepareDynamic(raw: unknown): string {
  const step1 = normalizeAndStripInvisible(String(raw ?? ''));
  const singleLine = step1.replace(/\s+/gu, ' ').trim();
  if (!singleLine) return '';
  return neutralizeStructure(singleLine);
}

/** 围栏外动态串：清洗 → 单行化 → 结构字符中和 → 空输出（空）。 */
export function cleanDynamicText(raw: unknown): string {
  const prepared = prepareDynamic(raw);
  if (!prepared) return EXPORT_PLACEHOLDERS.emptyDynamic;
  return cleanReplacementStages(prepared);
}

/** 反馈字段（标题 / 摘录 / 角色名 / 模型名 / 备注）：同一清洗链 + 单行化 + 结构中和 + 单项复扫失败关闭。 */
export function cleanFeedbackField(raw: unknown, maxChars?: number): string {
  const prepared = prepareDynamic(raw);
  if (!prepared) return '';
  const cleaned = cleanReplacementStages(prepared);
  const points = Array.from(cleaned);
  const capped =
    maxChars !== undefined && points.length > maxChars
      ? points.slice(0, maxChars).join('')
      : cleaned;
  if (capped && (hasSensitiveResidue(capped) || CREDENTIAL_GLOBAL.test(capped))) {
    CREDENTIAL_GLOBAL.lastIndex = 0;
    return EXPORT_PLACEHOLDERS.credential;
  }
  CREDENTIAL_GLOBAL.lastIndex = 0;
  return capped;
}

/** 整份导出文档复扫（失败关闭）：敏感残留 ∪ 凭据样式 ∪ 未归零 URL / IPv4 / 受保护链接 / 绝对路径。 */
export function exportDocumentBlocked(document: string): boolean {
  if (hasSensitiveResidue(document)) return true;
  CREDENTIAL_GLOBAL.lastIndex = 0;
  if (CREDENTIAL_GLOBAL.test(document)) return true;
  if (redactFreeText(document) !== document) return true;
  if (redactDataLinks(document) !== document) return true;
  if (redactProtectedLinks(document) !== document) return true;
  return redactAbsolutePaths(document) !== document;
}
