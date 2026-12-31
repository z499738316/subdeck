/*
 * 采用草稿为正文提案域（Phase 4 批 6，R-62…R-71）：
 * - 入参只 `{ id }`（payload 恒 `{ id }`）；kind=update / risk=write / elevated 由服务端强制；
 * - dryRun 顺序（b1–b7）：存在 → 仅复盘 → 草稿非空 → ≤20000 字不截断 → 不可见字符（允许 LF）→
 *   与正文不同 → 并发指纹（覆盖 content 与 definition，不改既有 OUTPUT_FINGERPRINT_FIELDS）→
 *   旧定义保真预检（脱敏会改变内容 / 存在敏感残留 → 固定失败、零提案）；
 * - diff：before = { chars, hash, markdown（经脱敏）}；after = { chars, hash, source:'draft' }（无正文）；
 * - execute 同步段（重读到写入无 await）：重读 → 复核指纹 → 重跑校验 → 新 definition（保留
 *   其它键）→ validateDefinitionValue → updateOutput（同一 store）→ 审计复用 ai.output.updated；
 * - 不触发生成 / 投递 / 外发，草稿正文不进模型 / 提案 / 审计。
 */
import { createHash } from 'node:crypto';
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import {
  displayRedactionText,
  hasSensitiveResidue,
  sanitizeString,
  sanitizeValue,
} from '../../../shared/version-redaction.js';
import { contentFingerprint, stableStringify } from '../proposals/audit.js';
import { notFoundTarget } from '../proposals/domain-shared.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from '../proposals/executors.js';
import { OUTPUT_AUDIT_ACTIONS, outputAuditDetail } from '../outputs/audit.js';
import { OUTPUT_MARKDOWN_MAX } from '../outputs/constants.js';
import { parseJsonObject } from '../outputs/domain-shared.js';
import {
  charLength,
  hasInvisibleChars,
  validateDefinitionValue,
} from '../outputs/definition-validate.js';
import { getOutputRow, updateOutput, type OutputRow } from '../outputs/store.js';
import { outputDisplayName } from '../outputs/validate.js';
import { scanSensitive } from '../tools/projection.js';
import type { PlatformDatabase } from '../../../types/db.js';

export const ADOPT_MESSAGES = Object.freeze({
  notPostmortem: '只有事故复盘支持采用草稿',
  emptyDraft: '草稿尚未生成',
  draftTooLong: '草稿超过 20000 字上限，无法直接采用',
  draftInvisible: '草稿包含不可见字符，无法直接采用',
  sameAsBody: '正文与草稿相同，无需采用',
  oldDefinitionResidue: '原正文含疑似凭据，脱敏会改变内容，无法采用',
  adoptedMessage: '草稿采用为正文',
  summary:
    '用取证草稿替换复盘正文：草稿 {draft} 字 → 正文 {draft} 字（上限 20000 字）；原正文 {previous} 字保留在提案中（经脱敏）；草稿内容请在产出详情的「取证草稿」查看',
});

function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** 并发指纹：覆盖草稿与定义（不改既有 OUTPUT_FINGERPRINT_FIELDS 与 update / delete / toggle 语义）。 */
export function adoptFingerprint(row: OutputRow): string {
  return contentFingerprint({
    type: row.type,
    enabled: row.enabled === 1,
    title: row.title,
    content: row.content ?? null,
    definition: parseJsonObject(row.definition),
  });
}

function oldDefinitionFidelityViolated(definition: Record<string, unknown>): boolean {
  const serialized = stableStringify(definition);
  if (CREDENTIAL_PATTERN.test(serialized)) return true;
  if (hasSensitiveResidue(serialized)) return true;
  if (scanSensitive(definition).length > 0) return true;
  return stableStringify(sanitizeValue(definition)) !== serialized;
}

function validateRowForAdopt(
  row: OutputRow,
):
  | { ok: true; draft: string; oldMarkdown: string; definition: Record<string, unknown> }
  | { ok: false; errors: string[] } {
  if (row.type !== 'postmortem') return { ok: false, errors: [ADOPT_MESSAGES.notPostmortem] };
  const draft = row.content ?? '';
  if (draft.trim() === '') return { ok: false, errors: [ADOPT_MESSAGES.emptyDraft] };
  if (charLength(draft) > OUTPUT_MARKDOWN_MAX) {
    return { ok: false, errors: [ADOPT_MESSAGES.draftTooLong] };
  }
  if (hasInvisibleChars(draft, true)) return { ok: false, errors: [ADOPT_MESSAGES.draftInvisible] };
  const definition = parseJsonObject(row.definition);
  const definitionRecord =
    typeof definition === 'object' && definition !== null && !Array.isArray(definition)
      ? (definition as Record<string, unknown>)
      : {};
  const oldMarkdown =
    typeof definitionRecord.markdown === 'string' ? definitionRecord.markdown : '';
  if (draft === oldMarkdown) return { ok: false, errors: [ADOPT_MESSAGES.sameAsBody] };
  if (oldDefinitionFidelityViolated(definitionRecord)) {
    return { ok: false, errors: [ADOPT_MESSAGES.oldDefinitionResidue] };
  }
  return { ok: true, draft, oldMarkdown, definition: definitionRecord };
}

function adoptDryRun(db: PlatformDatabase, args: Record<string, unknown>): DryRunResult {
  const row = getOutputRow(db, Number(args.id));
  if (!row) return notFoundTarget();
  const checked = validateRowForAdopt(row);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const draftChars = charLength(checked.draft);
  const previousChars = charLength(checked.oldMarkdown);
  const summary = ADOPT_MESSAGES.summary
    .replaceAll('{draft}', String(draftChars))
    .replace('{previous}', String(previousChars));
  const beforeMarkdown = displayRedactionText(sanitizeString(checked.oldMarkdown));
  return {
    ok: true,
    summary,
    diff: {
      before: {
        chars: previousChars,
        hash: shortHash(checked.oldMarkdown),
        markdown: beforeMarkdown,
      },
      after: { chars: draftChars, hash: shortHash(checked.draft), source: 'draft' },
    },
    targetRevision: null,
    targetFingerprint: adoptFingerprint(row),
    targetId: String(row.id),
    targetName: outputDisplayName(row.title),
    titleOverride: `采用草稿为正文「${row.title}」`,
    toolFields: {},
  };
}

function adoptCheckTarget(
  db: PlatformDatabase,
  targetId: string | null,
  _expectedRevision: number | null,
  expectedFingerprint: string | null,
): { ok: boolean; code?: 'target_missing' | 'target_changed' } {
  const row = targetId ? getOutputRow(db, Number(targetId)) : undefined;
  if (!row) return { ok: false, code: 'target_missing' };
  if (expectedFingerprint !== null && adoptFingerprint(row) !== expectedFingerprint) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

function resolveAdoptRow(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  targetId: string | null,
): { ok: true; row: OutputRow } | { ok: false; outcome: ExecOutcome } {
  const id = Number(targetId ?? args.id);
  const row = Number.isInteger(id) && id > 0 ? getOutputRow(db, id) : undefined;
  if (!row) return { ok: false, outcome: { ok: false, error: '目标对象不存在' } };
  const expected =
    typeof args.__adoptFingerprint === 'string' && args.__adoptFingerprint !== ''
      ? args.__adoptFingerprint
      : null;
  if (expected !== null && adoptFingerprint(row) !== expected) {
    return { ok: false, outcome: { ok: false, conflict: true } };
  }
  return { ok: true, row };
}

function adoptExecute(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  targetId: string | null,
): ExecOutcome {
  const resolved = resolveAdoptRow(db, args, targetId);
  if (!resolved.ok) return resolved.outcome;
  const row = resolved.row;
  const checked = validateRowForAdopt(row);
  if (!checked.ok) return { ok: false, error: checked.errors.join('；').slice(0, 200) };
  const nextDefinition: Record<string, unknown> = {
    ...checked.definition,
    markdown: checked.draft,
  };
  const errors: string[] = [];
  const validated = validateDefinitionValue('postmortem', nextDefinition, errors);
  if (validated === null || errors.length > 0) {
    return { ok: false, error: errors.join('；').slice(0, 200) || '复盘正文校验未通过' };
  }
  const updated = updateOutput(db, {
    id: row.id,
    title: row.title,
    definition: stableStringify(validated),
    schedule: row.schedule,
    delivery: row.delivery,
    now: Date.now(),
  });
  const title = updated?.title ?? row.title;
  return {
    ok: true,
    message: ADOPT_MESSAGES.adoptedMessage,
    auditAction: OUTPUT_AUDIT_ACTIONS.updated,
    auditTargetId: row.id,
    auditTargetName: title,
    auditDetail: {
      ...outputAuditDetail({
        id: row.id,
        title,
        type: row.type,
        changedFields: ['definition.markdown'],
      }),
      draftAdopted: true,
      draftChars: charLength(checked.draft),
      previousChars: charLength(checked.oldMarkdown),
      previousHash: shortHash(checked.oldMarkdown),
    },
  };
}

async function adoptSnapshot(
  db: PlatformDatabase,
  targetId: string,
): Promise<{ projection: Record<string, unknown> }> {
  const row = getOutputRow(db, Number(targetId));
  if (!row) return { projection: {} };
  return { projection: parseJsonObject(row.definition) as Record<string, unknown> };
}

export function adoptDraftDomain(db: PlatformDatabase): WriteDomainPort {
  return {
    kind: 'update',
    targetType: 'output',
    dryRun: (args) => adoptDryRun(db, args),
    checkTarget: (targetId, expectedRevision, expectedFingerprint) =>
      adoptCheckTarget(db, targetId, expectedRevision, expectedFingerprint),
    execute: (args, targetId) => adoptExecute(db, args, targetId),
    snapshotPolicy: 'update',
    snapshot: (targetId) => adoptSnapshot(db, targetId),
    confirmArgs: (row) => ({ __adoptFingerprint: row.target_fingerprint ?? '' }),
    domainAudit(_toolName: string, outcome: ExecOutcome) {
      if (!outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'output',
        targetId: typeof outcome.auditTargetId === 'number' ? outcome.auditTargetId : null,
        targetName: outcome.auditTargetName ?? '产出',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}
