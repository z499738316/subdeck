/*
 * 值班总结预设提案的 dryRun / execute（Phase 2 批次 3，N3 / T-D-01~03）：
 * - 标记来源封闭：preset_key / 名称 / 模板 / 类型 / 角色（自动）全为服务端常量，
 *   工具入参只有 period 与可改字段（schedule / delivery / dedupe）——任何入参键都不
 *   能影响预设标记（T-D-01(a)）；
 * - 同周期唯一：dryRun 与 execute 都查重并提示已有哪个；最终仲裁在数据库部分唯一索引
 *   （迁移 021），execute 捕获唯一冲突映射固定文案（T-D-03）；
 * - 与普通创建共用校验口径（cron 语法 / 渠道存在 / JSON 形状），闸门在本文件（dryRun
 *   与 execute 共用，T-D-02）；
 * - execute 走 store.insertTrigger 同一写入路径（显式列清单、webhook_token 恒不入）。
 */
import type { DryRunResult, ExecOutcome } from '../proposals/executors.js';
import { TRIGGER_AUDIT_ACTIONS, triggerAuditDetail } from './audit.js';
import {
  DIGEST_PRESET_NAMES,
  DIGEST_PRESET_SCHEDULES,
  DIGEST_PROMPT_TEMPLATES,
  digestPeriodOf,
  digestRowByKey,
  type DigestPeriod,
} from './digest.js';
import { cronErrorOf } from './domain-shared-internal.js';
import { jsonValueFieldErrors, normalizeJsonValueField } from './validate.js';
import { insertTrigger, triggerNameTaken, TriggerUniqueNameError } from './store.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** dryRun 与 execute 共用的入参解析（同一函数，T-D-02）；非法返回固定错误文案。 */
function digestArgsOf(
  db: PlatformDatabase,
  args: Record<string, unknown>,
):
  | { ok: true; period: DigestPeriod; schedule: string; delivery: string; dedupe: string }
  | {
      ok: false;
      error: string;
    } {
  // body 载体（与 create_trigger 同形——提案 payload 顶层键落在既有白名单）。
  const body = (args.body ?? {}) as Record<string, unknown>;
  const period = digestPeriodOf(body.period);
  if (!period) return { ok: false, error: '参数 period 必须是 daily 或 weekly' };
  for (const key of Object.keys(body)) {
    if (!(['period', 'schedule', 'delivery', 'dedupe'] as readonly string[]).includes(key)) {
      return { ok: false, error: `参数 ${key} 不可指定（内置总结模板不可修改）` };
    }
  }
  for (const key of Object.keys(args)) {
    if (key !== 'body') return { ok: false, error: `参数 ${key} 不可指定` };
  }
  const scheduleRaw = typeof body.schedule === 'string' ? body.schedule.trim() : '';
  const schedule = scheduleRaw !== '' ? scheduleRaw : DIGEST_PRESET_SCHEDULES[period];
  const cronError = cronErrorOf(schedule);
  if (cronError) return { ok: false, error: cronError };
  // m5 终审修复：值层校验与普通创建同强度——复用 validate.ts 的 jsonValueFieldErrors
  // （标量/标量数组形状 + 键集白名单「投递配置」/「去重配置」与 digest 键集一致）与
  // normalizeJsonValueField（stableStringify + 4096 字节上限）；normalize 输出即落库文本。
  const valueErrors = [
    ...jsonValueFieldErrors('投递配置', body.delivery),
    ...jsonValueFieldErrors('去重配置', body.dedupe),
  ];
  const deliveryErrors: string[] = [];
  const delivery = normalizeJsonValueField('投递配置', body.delivery, deliveryErrors);
  const dedupeErrors: string[] = [];
  const dedupe = normalizeJsonValueField('去重配置', body.dedupe, dedupeErrors);
  const firstError = [...valueErrors, ...deliveryErrors, ...dedupeErrors][0];
  if (firstError !== undefined) return { ok: false, error: firstError };
  const channelError = digestChannelError(db, delivery);
  if (channelError) return { ok: false, error: channelError };
  return { ok: true, period, schedule, delivery, dedupe };
}

/** 渠道存在性（与 domain-actions 的创建 / 修改 / 启用同一口径）。 */
function digestChannelError(db: PlatformDatabase, deliveryJson: string): string | null {
  let parsed: { channelIds?: unknown };
  try {
    parsed = JSON.parse(deliveryJson) as { channelIds?: unknown };
  } catch {
    return '投递配置解析失败';
  }
  const ids = Array.isArray(parsed.channelIds)
    ? parsed.channelIds.filter((id): id is number => Number.isInteger(id) && Number(id) >= 1)
    : [];
  if (ids.length === 0) return null;
  const missing = ids.filter((id) => {
    const row = db.prepare('SELECT enabled FROM notification_channels WHERE id = ?').get(id) as
      { enabled: number } | undefined;
    return !row || Number(row.enabled) !== 1;
  });
  if (missing.length === 0) return null;
  return `投递渠道不存在或已停用（编号：${missing.join('、')}）`;
}

/** 同周期唯一查重（dryRun 与 execute 共用；提示已有哪个）。 */
function digestExistsError(db: PlatformDatabase, period: DigestPeriod): string | null {
  const existing = digestRowByKey(db, period);
  if (!existing) return null;
  return `该周期的值班总结已存在：「${existing.name}」（同一周期至多一个；可修改或停用现有那条）`;
}

/** 创建值班总结的 dryRun（同周期唯一在提案生成时即拒绝；m6：常量名占用同样预检）。 */
export function digestDryRun(db: PlatformDatabase, args: Record<string, unknown>): DryRunResult {
  const parsed = digestArgsOf(db, args);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  const existsError = digestExistsError(db, parsed.period);
  if (existsError) return { ok: false, errors: [existsError] };
  const name = DIGEST_PRESET_NAMES[parsed.period];
  // m6 终审修复：普通触发器先占预设名（如「值班总结 · 每日」）时 dryRun 即失败，
  // 不再拖到 execute 以「触发器名称已存在」失败（dryRun 与 execute 结果一致）。
  if (triggerNameTaken(db, name)) {
    return {
      ok: false,
      errors: [`名称「${name}」已被其他触发器占用（改名后重试，或修改占用该名称的触发器）`],
    };
  }
  return {
    ok: true,
    summary: `将创建${name}（内置总结模板不可修改；同周期至多一个；运行只读聚合不调用工具）`,
    diff: {
      willCreate: {
        name,
        type: 'cron',
        schedule: parsed.schedule,
        delivery: parsed.delivery,
        dedupe: parsed.dedupe,
        presetKey: parsed.period,
      },
    },
    targetName: name,
  };
}

/** 创建值班总结的 execute（服务端常量构造完整行；预设唯一冲突映射固定文案）。 */
export async function executeDigest(
  db: PlatformDatabase,
  args: Record<string, unknown>,
): Promise<ExecOutcome> {
  const parsed = digestArgsOf(db, args);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const existsError = digestExistsError(db, parsed.period);
  if (existsError) return { ok: false, error: existsError };
  const name = DIGEST_PRESET_NAMES[parsed.period];
  let created;
  try {
    created = insertTrigger(db, {
      name,
      type: 'cron',
      schedule: parsed.schedule,
      event_key: null,
      filter: '{}',
      agent_id: null,
      prompt_template: DIGEST_PROMPT_TEMPLATES[parsed.period],
      delivery: parsed.delivery,
      dedupe: parsed.dedupe,
      enabled: 1,
      preset_key: parsed.period,
      createdBy: 'proposal',
      now: Date.now(),
    });
  } catch (err) {
    // T-D-03：最终仲裁在数据库部分唯一索引——并发批准两张同周期提案时第二张在此被挡。
    if (err instanceof TriggerUniqueNameError) return { ok: false, error: err.message };
    const message = err instanceof Error ? String(err.message) : '';
    if (/UNIQUE constraint failed/i.test(message)) {
      return { ok: false, error: '该周期的值班总结已存在（同一周期至多一个）' };
    }
    throw err;
  }
  return {
    ok: true,
    auditAction: TRIGGER_AUDIT_ACTIONS.created,
    auditTargetId: created.id,
    auditTargetName: created.name,
    auditDetail: {
      ...triggerAuditDetail({ id: created.id, name: created.name, type: created.type }),
      presetKey: parsed.period,
    },
  };
}
