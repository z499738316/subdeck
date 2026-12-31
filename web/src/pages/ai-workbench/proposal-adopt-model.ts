/**
 * 采用草稿提案结构识别与投影（Phase 4 批 6，02-ui §3.4）：
 * diff.before.chars ∧ diff.after.chars ∧ diff.after.source === 'draft'；
 * 草稿正文绝不出现（只显示计数与旧正文脱敏文本）；结构不符回退通用渲染。
 */
export interface AdoptDraftView {
  beforeChars: number;
  afterChars: number;
  beforeMarkdown: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function adoptDraftViewOf(proposal: { diff?: unknown }): AdoptDraftView | null {
  const diff = proposal?.diff;
  if (!isRecord(diff)) return null;
  const before = diff.before;
  const after = diff.after;
  if (!isRecord(before) || !isRecord(after)) return null;
  const beforeChars = nonNegNumber(before.chars);
  const afterChars = nonNegNumber(after.chars);
  if (beforeChars === null || afterChars === null) return null;
  if (after.source !== 'draft') return null;
  if (typeof before.markdown !== 'string') return null;
  return { beforeChars, afterChars, beforeMarkdown: before.markdown };
}

export function isAdoptDraft(proposal: { diff?: unknown }): boolean {
  return adoptDraftViewOf(proposal) !== null;
}

export function adoptCountsText(view: AdoptDraftView): string {
  return `原正文 ${view.beforeChars} 字 → 草稿 ${view.afterChars} 字`;
}
