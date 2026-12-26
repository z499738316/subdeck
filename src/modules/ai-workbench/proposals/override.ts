/*
 * 能力覆盖（批次 3 端点 22 服务端）：只允许 enabled / descriptionOverride / roleVisibility；
 * enabled 严格 true 清除逾期（M6 重新确认语义）；变更写审计（ai.capability.updated，CO6）。
 */
import { HttpError } from '../../../infra/errors.js';
import { descriptionAddressPattern } from '../declaration-rules.js';
import { validateAiReason } from '../schema-rules.js';
import { hasSensitiveResidue, sanitizeValue } from '../../../shared/version-redaction.js';
import type { CapabilityOverrideInput } from '../service.js';
import type { PlatformDatabase } from '../../../types/db.js';

interface OverrideChange {
  sets: string[];
  values: Array<string | number>;
  changed: string[];
  enabledAfter: boolean;
  staleAfter: boolean;
}

function planOverride(
  row: { enabled: number; stale: number },
  input: CapabilityOverrideInput,
  now: number,
): OverrideChange {
  const sets: string[] = ['updated_at = ?'];
  const values: Array<string | number> = [now];
  const changed: string[] = [];
  let enabledAfter = Number(row.enabled) === 1;
  let staleAfter = Number(row.stale) === 1;
  if (typeof input.enabled === 'boolean') {
    sets.push('enabled = ?');
    values.push(input.enabled ? 1 : 0);
    if (input.enabled !== enabledAfter) changed.push('enabled');
    enabledAfter = input.enabled;
    if (input.enabled && staleAfter) {
      sets.push('stale = 0');
      staleAfter = false;
      changed.push('stale');
    }
  }
  if (typeof input.descriptionOverride === 'string') {
    assertDescriptionOverride(input.descriptionOverride);
    sets.push('description_override = ?');
    values.push(input.descriptionOverride);
    changed.push('descriptionOverride');
  }
  if (
    input.roleVisibility !== undefined &&
    input.roleVisibility !== null &&
    !Array.isArray(input.roleVisibility)
  ) {
    // fail-closed（返工 M-1）：类型不符不静默忽略，直接拒绝
    throw new HttpError(422, '角色可见性必须是字符串数组', { code: 'validation_failed' });
  }
  if (Array.isArray(input.roleVisibility)) {
    assertRoleVisibility(input.roleVisibility);
    sets.push('role_visibility = ?');
    values.push(JSON.stringify(input.roleVisibility.slice(0, 32)));
    changed.push('roleVisibility');
  }
  return { sets, values, changed, enabledAfter, staleAfter };
}

/**
 * 描述覆盖卫生（返工 M-1 / T16-03）：A10 同款 + 地址样式 + 脱敏残留 + 长度 20–300。
 */
function assertDescriptionOverride(text: string): void {
  if (text.length < 20 || text.length > 300) {
    throw new HttpError(422, '描述覆盖长度须在 20 到 300 字之间', { code: 'validation_failed' });
  }
  if (descriptionAddressPattern(text)) {
    throw new HttpError(422, '描述覆盖含地址样式（URL/IP/绝对路径）', {
      code: 'validation_failed',
    });
  }
  if (/cookie|secret|token/i.test(text)) {
    throw new HttpError(422, '描述覆盖含敏感词', { code: 'validation_failed' });
  }
  const reasonErrors = validateAiReason(text);
  if (reasonErrors.length > 0) {
    throw new HttpError(422, '描述覆盖含 URL/IP/邮箱/密钥样式或绝对路径', {
      code: 'validation_failed',
    });
  }
  if (hasSensitiveResidue(String(sanitizeValue(text)))) {
    throw new HttpError(422, '描述覆盖含敏感残留', { code: 'validation_failed' });
  }
}

/** 角色可见性元素校验（返工 M-1）：字符串、无空白引号反斜杠、≤64。 */
function assertRoleVisibility(items: unknown[]): void {
  if (items.length > 32) {
    throw new HttpError(422, '角色可见性最多 32 项', { code: 'validation_failed' });
  }
  for (const item of items) {
    if (typeof item !== 'string' || !/^[^\s"'\\]{1,64}$/.test(item)) {
      throw new HttpError(422, '角色可见性元素必须是 1 到 64 字的非空白字符串', {
        code: 'validation_failed',
      });
    }
  }
}

export function overrideCapabilityRow(
  db: PlatformDatabase,
  toolName: string,
  input: CapabilityOverrideInput,
  now: number,
  actor: { username: string },
  audit:
    | {
        write(entry: {
          action: string;
          targetType: string;
          targetId?: number | null;
          targetName?: string;
          detail?: Record<string, unknown>;
          username?: string;
        }): unknown;
      }
    | undefined,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): { toolName: string; enabled: boolean; stale: boolean; roleVisibility: string[] } {
  const row = db
    .prepare(
      'SELECT tool_name, enabled, stale, role_visibility FROM ai_workbench_capabilities WHERE tool_name = ?',
    )
    .get(toolName) as
    { tool_name: string; enabled: number; stale: number; role_visibility: string } | undefined;
  if (!row || row.tool_name !== toolName) {
    throw new HttpError(404, '能力不存在', { code: 'not_found' });
  }
  const plan = planOverride(row, input, now);
  db.prepare(
    `UPDATE ai_workbench_capabilities SET ${plan.sets.join(', ')} WHERE tool_name = ?`,
  ).run(...plan.values, toolName);
  try {
    audit?.write({
      action: 'ai.capability.updated',
      targetType: 'ai_capability',
      targetName: toolName,
      detail: { changed: plan.changed, enabled: plan.enabledAfter, stale: plan.staleAfter },
      username: actor.username,
    });
  } catch {
    warn('ai.capability.updated 审计写入失败', { toolName });
  }
  return {
    toolName,
    enabled: plan.enabledAfter,
    stale: plan.staleAfter,
    roleVisibility: Array.isArray(input.roleVisibility) ? input.roleVisibility.slice(0, 32) : [],
  };
}
