import { AUDIT_DETAIL_BUDGET, AUDIT_DETAIL_MAX, AUDIT_DETAIL_VERSION } from './constants.js';
import type { AuditChange } from './push.js';
import type { AuditContent } from './sanitize.js';
import {
  clampText,
  deriveSummary,
  entryPriority,
  sanitizeContent,
  sanitizeEntry,
  sanitizeExtra,
  sliceCodePoints,
} from './sanitize.js';

/*
 * 审计明细结构构建与预算压缩（S6-6b-2 自 src/audit-detail.js 移出）。
 * 超预算时按 P2 → P1 → 压缩 summary/content → 缩短单值的顺序裁剪，始终返回合法 JSON；
 * 裁剪顺序、预算常量与急fallback 返回结构不变。
 */

interface MaterializeInput {
  summary: string;
  snapshot: boolean;
  changes: AuditChange[];
  content: AuditContent | null;
  extra: Record<string, unknown>;
  omitted: number;
  summaryCap: number;
  truncated: boolean;
}

interface AuditDetail {
  v: number;
  summary: string;
  snapshot?: boolean;
  changes?: AuditChange[];
  content?: AuditContent;
  omitted?: number;
  truncated?: boolean;
  [key: string]: unknown;
}

interface BuiltDetail {
  detail: AuditDetail;
  json: string;
  summaryClipped: boolean;
}

function materialize({
  summary,
  snapshot,
  changes,
  content,
  extra,
  omitted,
  summaryCap,
  truncated,
}: MaterializeInput): BuiltDetail {
  const fullText = `${summary}${omitted > 0 ? ` · 等 ${omitted} 项` : ''}`;
  const clipped = sliceCodePoints(fullText, summaryCap);
  const summaryClipped = clipped !== fullText;
  const detail: AuditDetail = { v: AUDIT_DETAIL_VERSION, summary: clipped || '无字段变化' };
  if (snapshot) detail.snapshot = true;
  detail.changes = changes;
  if (content) detail.content = content;
  if (omitted > 0) detail.omitted = omitted;
  detail.truncated = Boolean(
    truncated || omitted > 0 || summaryClipped || changes.some((entry) => entry.truncated),
  );
  Object.assign(detail, extra);
  return { detail, json: JSON.stringify(detail), summaryClipped };
}

interface ValueCaps {
  url: number;
  text: number;
  list: number;
}

const VALUE_STEPS: ReadonlyArray<ValueCaps> = [
  { url: 200, text: 120, list: 10 },
  { url: 120, text: 80, list: 6 },
  { url: 80, text: 60, list: 3 },
  { url: 40, text: 30, list: 1 },
];

function shrinkValuesStep(changes: AuditChange[], step: number): boolean {
  if (step >= VALUE_STEPS.length) return false;
  const caps = VALUE_STEPS[step];
  let changed = false;
  for (const entry of changes) {
    for (const side of ['from', 'to']) {
      if (typeof entry[side] !== 'string') continue;
      const max = entry.type === 'url' ? caps.url : caps.text;
      const value = clampText(entry[side], max);
      if (value.value !== entry[side]) {
        entry[side] = value.value;
        entry.truncated = true;
        changed = true;
      }
    }
    for (const side of ['added', 'removed']) {
      if (!Array.isArray(entry[side]) || entry[side].length <= caps.list) continue;
      entry[side] = entry[side].slice(0, caps.list);
      entry.truncated = true;
      changed = true;
    }
    if (entry.type === 'list' || entry.type === 'headers') {
      for (const side of ['from', 'to']) {
        if (!Array.isArray(entry[side]) || entry[side].length <= caps.list) continue;
        entry[side] = entry[side].slice(0, caps.list);
        entry.truncated = true;
        changed = true;
      }
    }
  }
  return changed;
}

function compressContentStep(content: AuditContent | null): boolean {
  if (!content) return false;
  if (Array.isArray(content.changedFields) && content.changedFields.length > 6) {
    content.changedFields = content.changedFields.slice(0, 6);
    content.truncated = true;
    return true;
  }
  if (Array.isArray(content.changedFields) && content.changedFields.length > 3) {
    content.changedFields = content.changedFields.slice(0, 3);
    content.truncated = true;
    return true;
  }
  if (Array.isArray(content.changedFields) && content.changedFields.length) {
    delete content.changedFields;
    content.truncated = true;
    return true;
  }
  for (const key of ['added', 'removed', 'modified', 'hash', 'sourceHost', 'previousVersionNo']) {
    if (content[key] !== undefined) {
      delete content[key];
      content.truncated = true;
      return true;
    }
  }
  return false;
}

function findDropIndex(changes: AuditChange[]): number {
  let lowest = -1;
  for (const entry of changes) lowest = Math.max(lowest, entryPriority(entry));
  if (lowest > 0) {
    for (let index = changes.length - 1; index >= 0; index -= 1) {
      if (entryPriority(changes[index]) === lowest) return index;
    }
  }
  // 兜底：所有条目都是 P0 时仍保留前 12 条，防止病态输入突破 8KB。
  return changes.length > 12 ? changes.length - 1 : -1;
}

interface RenderState {
  omitted: number;
  summaryCap: number;
  truncated: boolean;
}

interface BuildAuditDetailInput {
  summary?: string;
  snapshot?: boolean;
  changes?: unknown;
  content?: unknown;
  extra?: unknown;
  budget?: number;
}

/**
 * 生成统一 detail。changes 只接受白名单结构；超预算时按 P2 → P1 → 压缩
 * summary/content → 缩短单值的顺序裁剪，始终返回合法 JSON。
 */
export function buildAuditDetail({
  summary = '',
  snapshot = false,
  changes: rawChanges = [],
  content: rawContent = null,
  extra = {},
  budget = AUDIT_DETAIL_BUDGET,
}: BuildAuditDetailInput = {}): AuditDetail {
  const state = createAuditState({ rawChanges, rawContent, extra });
  const { changes, extras } = state;
  const { truncated } = state;
  const { content } = state;
  const totalChanges = changes.length;
  let omitted = 0;
  const summaryCap = 200;
  const valueStep = 0;

  const customSummary = clampText(summary, 200).value;

  const render = (next: RenderState) =>
    materialize({
      summary: customSummary || deriveSummary(changes, content),
      snapshot,
      changes,
      content,
      extra: extras,
      omitted: next.omitted,
      summaryCap: next.summaryCap,
      truncated: next.truncated,
    });

  let built = render({ omitted, summaryCap, truncated });
  ({ built, omitted } = compressWithinBudget({
    built,
    render,
    changes,
    content,
    budget,
    omitted,
    summaryCap,
    valueStep,
    truncated,
  }));

  if (built.json.length > AUDIT_DETAIL_MAX) {
    // 理论上不可达：上面的裁剪已把结构压到预算内。这里仍保证落库是合法 JSON。
    return emergencyDetail(omitted, totalChanges);
  }
  return built.detail;
}

function emergencyDetail(omitted: number, totalChanges: number): AuditDetail {
  return {
    v: AUDIT_DETAIL_VERSION,
    summary: '明细过长，已省略',
    changes: [],
    truncated: true,
    omitted: Math.max(omitted, totalChanges),
  };
}

interface AuditStateInput {
  rawChanges?: unknown;
  rawContent?: unknown;
  extra?: unknown;
}

interface AuditState {
  changes: AuditChange[];
  content: AuditContent | null;
  truncated: boolean;
  extras: Record<string, unknown>;
}

function createAuditState({ rawChanges, rawContent, extra }: AuditStateInput): AuditState {
  const changes: AuditChange[] = [];
  let truncated = false;
  for (const raw of Array.isArray(rawChanges) ? rawChanges : []) {
    const sanitized = sanitizeEntry(raw);
    if (!sanitized) continue;
    changes.push(sanitized.entry);
    if (sanitized.truncated) truncated = true;
  }
  const content = sanitizeContent(rawContent as Parameters<typeof sanitizeContent>[0]);
  if (rawContent && !content) truncated = true;
  return { changes, content, truncated, extras: sanitizeExtra(extra) };
}

interface CompressState {
  built: BuiltDetail;
  render: (next: RenderState) => BuiltDetail;
  changes: AuditChange[];
  content: AuditContent | null;
  budget: number;
  omitted: number;
  summaryCap: number;
  valueStep: number;
  truncated: boolean;
}

interface CompressResult {
  built: BuiltDetail;
  omitted: number;
  summaryCap: number;
  valueStep: number;
  truncated: boolean;
}

function compressWithinBudget(state: CompressState): CompressResult {
  let { built, omitted, summaryCap, valueStep, truncated } = state;
  const { render, changes, content, budget } = state;
  while (built.json.length > budget) {
    const dropIndex = findDropIndex(changes);
    if (dropIndex >= 0) {
      changes.splice(dropIndex, 1);
      omitted += 1;
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    if (compressContentStep(content)) {
      truncated = true;
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    if (summaryCap > 40) {
      summaryCap = Math.max(40, summaryCap - 40);
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    if (valueStep < VALUE_STEPS.length) {
      const changed = shrinkValuesStep(changes, valueStep);
      valueStep += 1;
      if (changed) truncated = true;
      built = render({ omitted, summaryCap, truncated });
      continue;
    }
    break;
  }
  return { built, omitted, summaryCap, valueStep, truncated };
}
