/*
 * 取证 / 诊断共享类型与对象解析（Phase 3 批次 2，R19 / R21 / AC-09 / AC-10）：
 * - 对象类型封闭枚举；数字编号类型仅接受正整数，订阅使用 `subscriptionId`（sub_<40hex>）；
 * - 窗口边缘阈值（5 分钟）：证据落在窗口边缘时最高只到 suspected，不升为 confirmed；
 * - 所有自由文本进入输出前经 safeLabel / safeBlock（URL / IPv4 / 凭据整值省略）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { subscriptionIdForName } from '../../b3b/subscription-id.js';
import { FORENSICS_FAULT_TYPES, FORENSICS_OBJECT_TYPES } from '../tools/schemas.js';
import { safeLabel } from '../outputs/safe-text.js';

export type ForensicsObjectType = (typeof FORENSICS_OBJECT_TYPES)[number];
export type ForensicsFaultType = (typeof FORENSICS_FAULT_TYPES)[number];

export const FAULT_TYPE_LABELS: Readonly<Record<ForensicsFaultType, string>> = Object.freeze({
  subscription_source_fallback: '订阅源失败回退',
  member_disabled: '成员停用',
  rule_error: '规则错误',
  ai_upstream_failure: 'AI 上游连续失败',
  mcp_check_failed: 'MCP 检查失败',
});

export const FAULT_FINDING_IDS: Readonly<Record<ForensicsFaultType, string>> = Object.freeze({
  subscription_source_fallback: 'F1',
  member_disabled: 'F2',
  rule_error: 'F3',
  ai_upstream_failure: 'F4',
  mcp_check_failed: 'F5',
});

export const FIX_STEP_TEMPLATES: Readonly<
  Record<ForensicsFaultType, ReadonlyArray<{ mode: 'manual' | 'proposal'; text: string }>>
> = Object.freeze({
  subscription_source_fallback: [
    { mode: 'manual', text: '检查源站可达性与证书状态' },
    { mode: 'manual', text: '查看最近拉取错误并决定是否手动触发体检' },
    { mode: 'proposal', text: '必要时替换失效源地址；该操作可生成修改提案，由管理员审批后生效' },
  ],
  member_disabled: [
    { mode: 'proposal', text: '如非预期，可生成重新启用该成员的修改提案，由管理员审批后生效' },
    { mode: 'manual', text: '核对引用关系，确认停用是否有计划内变更记录' },
  ],
  rule_error: [
    { mode: 'manual', text: '查看报错位置并修正规则内容' },
    { mode: 'proposal', text: '必要时回滚到上一版本；该操作可生成修改提案' },
    { mode: 'manual', text: '修正后重新执行本地校验确认通过' },
  ],
  ai_upstream_failure: [
    { mode: 'manual', text: '查看上游服务状态与配额' },
    { mode: 'manual', text: '核对密钥有效性与候选配置' },
    { mode: 'proposal', text: '必要时临时切换候选顺序；该操作可生成修改提案' },
  ],
  mcp_check_failed: [
    { mode: 'manual', text: '查看检查错误码并核对配置' },
    { mode: 'manual', text: '确认端点可达性后重新执行巡检' },
  ],
});

export interface ForensicsWindow {
  fromMs: number;
  toMs: number;
}

export interface ObjectSelectorInput {
  objectType?: string;
  objectId?: number;
  subscriptionId?: string;
}

export interface ResolvedObject {
  type: ForensicsObjectType;
  id: number | null;
  name: string;
  exists: boolean;
  /** 订阅对象解析出的名称（subscription_states / subscription_checks 匹配）。 */
  subscriptionName: string | null;
  subscriptionDisplayName: string | null;
  /** 聚合配置引用的订阅名称集合（成员停用依赖判定）。 */
  aggregateSubscriptions: string[];
}

export function parseConfigSubscriptions(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as Record<string, unknown>).subscriptions;
    if (!Array.isArray(raw)) return [];
    const names: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) names.push(item.trim());
      else if (item && typeof item === 'object') {
        const name = (item as Record<string, unknown>).name;
        if (typeof name === 'string' && name.trim()) names.push(name.trim());
      }
    }
    return [...new Set(names)];
  } catch {
    return [];
  }
}

export function resolveSubscriptionName(
  db: PlatformDatabase,
  subscriptionId: string | undefined,
): { name: string; displayName: string } | null {
  if (!subscriptionId) return null;
  const states = db.prepare('SELECT name FROM subscription_states').all() as Array<{
    name: string;
  }>;
  const checkNames = db
    .prepare(
      'SELECT DISTINCT subscription_name AS name, display_name FROM subscription_checks ORDER BY id DESC',
    )
    .all() as Array<{ name: string; display_name: string }>;
  const display = new Map<string, string>();
  for (const row of checkNames) {
    if (!display.has(row.name)) display.set(row.name, row.display_name || '');
  }
  const names = new Set<string>([
    ...states.map((row) => row.name),
    ...checkNames.map((r) => r.name),
  ]);
  for (const name of names) {
    if (subscriptionIdForName(name) === subscriptionId) {
      return { name, displayName: display.get(name) || name };
    }
  }
  return null;
}

function emptyResolved(type: ForensicsObjectType, id: number | null): ResolvedObject {
  return {
    type,
    id,
    name: '',
    exists: false,
    subscriptionName: null,
    subscriptionDisplayName: null,
    aggregateSubscriptions: [],
  };
}

function resolveSubscriptionObject(
  db: PlatformDatabase,
  type: ForensicsObjectType,
  subscriptionId: string | undefined,
): ResolvedObject {
  const resolved = resolveSubscriptionName(db, subscriptionId);
  return {
    ...emptyResolved(type, null),
    name: resolved ? safeLabel(resolved.displayName, 80) : '',
    exists: Boolean(resolved),
    subscriptionName: resolved?.name ?? null,
    subscriptionDisplayName: resolved?.displayName ?? null,
  };
}

function resolveAggregateObject(
  db: PlatformDatabase,
  type: ForensicsObjectType,
  id: number,
): ResolvedObject {
  const row = db.prepare('SELECT id, name, config FROM aggregates WHERE id = ?').get(id) as
    { id: number; name: string; config: string | null } | undefined;
  return {
    ...emptyResolved(type, id),
    name: row ? safeLabel(row.name, 80) : '',
    exists: Boolean(row),
    aggregateSubscriptions: row ? parseConfigSubscriptions(row.config) : [],
  };
}

const PLAIN_OBJECT_TABLES: Readonly<Record<string, string>> = Object.freeze({
  resource: 'resources',
  monitor: 'service_monitors',
  host: 'hosts',
  mcp_server: 'mcp_servers',
});

function resolvePlainObject(
  db: PlatformDatabase,
  type: ForensicsObjectType,
  id: number,
): ResolvedObject {
  const table = PLAIN_OBJECT_TABLES[type];
  if (!table) return emptyResolved(type, id);
  const row = db.prepare(`SELECT id, name FROM ${table} WHERE id = ?`).get(id) as
    { id: number; name: string } | undefined;
  return {
    ...emptyResolved(type, id),
    name: row ? safeLabel(row.name, 80) : '',
    exists: Boolean(row),
  };
}

/** 解析对象选择器；未提供 objectType 返回 null。 */
export function resolveObjectSelector(
  db: PlatformDatabase,
  input: ObjectSelectorInput,
): ResolvedObject | null {
  if (!input.objectType) return null;
  const type = input.objectType as ForensicsObjectType;
  if (!(FORENSICS_OBJECT_TYPES as readonly string[]).includes(type)) return null;
  if (type === 'subscription') return resolveSubscriptionObject(db, type, input.subscriptionId);
  const id = typeof input.objectId === 'number' ? input.objectId : null;
  if (id === null || !Number.isInteger(id) || id < 1) return emptyResolved(type, null);
  if (type === 'aggregate') return resolveAggregateObject(db, type, id);
  return resolvePlainObject(db, type, id);
}

/** MCP 最近检查状态的明确失败集合（数据面 check-service 写入 'bad'；'warn' 为告警、
 * 'unknown' 为未检查/待重检、'' 为无记录——均不按检查失败处理）。 */
export const MCP_FAILED_CHECK_STATUSES: readonly string[] = Object.freeze(['bad', 'error']);

export function isMcpCheckFailedStatus(status: unknown): boolean {
  return MCP_FAILED_CHECK_STATUSES.includes(String(status ?? ''));
}

export const EDGE_MARGIN_MS = 5 * 60_000;

/** 证据时刻是否落在窗口边缘（距窗口起点或终点不超过 5 分钟）。 */
export function isEdgeTime(ms: number, window: ForensicsWindow): boolean {
  if (!Number.isFinite(ms)) return true;
  return ms < window.fromMs + EDGE_MARGIN_MS || ms > window.toMs - EDGE_MARGIN_MS;
}

export function isoToMs(value: unknown): number {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

export function safeText(value: unknown, max = 80): string {
  return safeLabel(value, max);
}
