/**
 * 产出导出纯函数与本地下载（Phase 3 批 3，02-ui §4.5 / A5）：
 * 前端本地 Blob 下载 Markdown 纯文本（UTF-8、LF、≤128 KiB），零网络请求、不写审计 /
 * 浏览器持久存储；文件名清洗（保留字符替换、Cc 替换为下划线、Cf 与 Zl/Zp 剥除、去首尾点与空白、
 * 64 码点、空→产出），扩展名固定由代码追加 `.md`。导出前剥除去 LF / TAB 外的控制字符（含 C1）
 * 与 Cf 不可见字符作为底线；字符表复用 timeline-group 的 stripCandidateChars 单一来源。
 */
import { stripCandidateChars } from './timeline-group';

/** 单文件导出上限（UTF-8 字节，与 content 列一致）。 */
export const OUTPUT_EXPORT_MAX_BYTES = 128 * 1024;

// 文件名清洗：C0（含控制字符）+ DEL/C1 全部替换为 `_`（再经 stripCandidateChars 剥除 Cf / Zl / Zp）。
// eslint-disable-next-line no-control-regex -- 文件名控制字符替换为下划线（01 §4.4）
const FILENAME_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

/** 导出正文底线：剥除除 LF / TAB 外的控制字符（含 C1/DEL）与 Cf 不可见字符；其余原文不改写。 */
export function stripExportControls(text: string): string {
  return stripCandidateChars(text, { keepLfTab: true });
}

/** UTF-8 字节长度（128 KiB 判定单位）。 */
export function exportByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** 本地时间戳 YYYYMMDD-HHmm（文件名用）。 */
export function exportFileStamp(ms: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(ms);
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}`;
}

function trimDotsAndSpaces(value: string): string {
  return value.replace(/^[\s.]+|[\s.]+$/g, '');
}

/**
 * 标题 → 文件名主体：路径分隔符与 Windows 保留字符 `[\\/:*?"<>|]`、控制字符替换为 `_`；
 * 剥除 Cf 不可见字符（含 RLO / 零宽）与 Zl / Zp 行 / 段分隔符（U+2028 / U+2029）；
 * 去首尾点与空白；限 64 码点；空则「产出」。
 */
export function exportFileStem(title: string): string {
  const replaced = title.replace(/[\\/:*?"<>|]/g, '_').replace(FILENAME_CONTROL_CHARS, '_');
  const cleaned = stripCandidateChars(replaced, { stripLineSeparators: true });
  const limited = Array.from(trimDotsAndSpaces(cleaned)).slice(0, 64).join('');
  const stem = trimDotsAndSpaces(limited);
  return stem === '' ? '产出' : stem;
}

export type OutputExportKind = 'report' | 'postmortem_body' | 'postmortem_draft';

/** 文件名：报表 `{标题}-{stamp}.md`；复盘正文 `{标题}-正文-{stamp}.md`；草稿 `{标题}-取证草稿-{stamp}.md`。 */
export function outputExportFileName(
  kind: OutputExportKind,
  title: string,
  timeMs: number | null | undefined,
  now = Date.now(),
): string {
  const suffix =
    kind === 'postmortem_body' ? '-正文' : kind === 'postmortem_draft' ? '-取证草稿' : '';
  return `${exportFileStem(title)}${suffix}-${exportFileStamp(timeMs ?? now)}.md`;
}

export type OutputExportResult =
  { ok: true; fileName: string } | { ok: false; reason: 'too_large' | 'failed'; fileName: string };

/**
 * 本地生成下载：Blob（text/markdown;charset=utf-8）→ createObjectURL → a[download] → click →
 * revokeObjectURL；零网络；超 128 KiB 不下载。
 */
export function downloadOutputMarkdown(input: {
  kind: OutputExportKind;
  title: string;
  text: string;
  timeMs: number | null | undefined;
  now?: number;
}): OutputExportResult {
  const fileName = outputExportFileName(input.kind, input.title, input.timeMs, input.now);
  const text = stripExportControls(input.text);
  if (exportByteLength(text) > OUTPUT_EXPORT_MAX_BYTES) {
    return { ok: false, reason: 'too_large', fileName };
  }
  try {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
    return { ok: true, fileName };
  } catch {
    return { ok: false, reason: 'failed', fileName };
  }
}
