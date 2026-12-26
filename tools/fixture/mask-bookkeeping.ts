// 元数据簿记与去重状态表（A1/A2）脱敏：
// - app_meta：键值行逐行处理（固定产品键整键重写；订阅名派生键按映射后的名称重派生；
//   未知键 fail-closed）。value 里的明文订阅名与 subscription_states.name 同一映射。
// - auth_sessions：凭据摘要口径（id/username 映射、token_hash 重算）。
// - schema_migrations：迁移簿记，最小动作（审计按迁移目录逐行核对）。
// - A2 六张去重状态表：纯状态（外键/代码常量枚举/时间戳），最小动作。
import crypto from 'node:crypto';
import { digest, mapName } from './deterministic.ts';
import { sha256Hex } from './crypto.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';
import { mapNameColumn, newOutput, setColumn } from './mask-helpers.ts';

type Row = Record<string, unknown>;

// src 固定键清单：b3b/subscriptions/host-model.ts、repository.ts、platform/migrator/migrator.ts。
const APP_META_FIXED_KEYS = new Set([
  'subscription_host_meta_gen_v1',
  'subscription_engine_cleanup_v1',
  'schema_origin',
  'source_sha256',
  'migrated_at',
  'baseline_version',
  'source_table_count',
  'migrator_version',
  'app_version',
]);
const APP_META_DERIVED_PREFIX = 'subscription_host_meta_v1:';
// subscription_engine_cleanup_v1 的 JSON 结构键（b3b/subscriptions/repository.ts）。
const CLEANUP_VALUE_KEYS = new Set(['names', 'hiddenIds']);

interface BookkeepingContext extends MaskHelperContext {
  consistency: MaskHelperContext['consistency'] & {
    subscriptionName(name: unknown): string;
    subscriptionNameByMetaDigest(value: unknown): string;
  };
  bumpClass(name: string, count?: number): void;
  note(table: string, message: unknown): void;
  allowedClear(name: string): void;
}

/** 固定产品键整键重写：主键（产品常量）做种子，哨兵形状、同键同映射，不保留原键子串。 */
function mapFixedKey(key: string): string {
  return `Fixture-${digest(`app-meta-key:${key}`).slice(0, 8)}`;
}

/** 未知键整键映射：以 rowid 为种子（未知键可能是私名，禁止以原值作哈希输入）。 */
function mapUnknownKey(row: Row): string {
  return mapName(`app-meta-unknown-key:${row.__rowid}`, 16);
}

function mapCleanupValue(
  row: Row,
  value: string,
  out: MaskOutput,
  ctx: BookkeepingContext,
): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  const extra = Object.keys(record).filter((name) => !CLEANUP_VALUE_KEYS.has(name));
  if (extra.length) {
    ctx.bumpClass('app_meta_unknown_value_key', extra.length);
    ctx.allowedClear('app_meta.value');
    setColumn(row, out, 'value', '', 'C');
    return true;
  }
  const names = Array.isArray(record.names)
    ? record.names.map((item: unknown) => ctx.consistency.subscriptionName(item))
    : [];
  const hiddenIds = Array.isArray(record.hiddenIds)
    ? record.hiddenIds.map((item: unknown) => (Number.isFinite(Number(item)) ? Number(item) : 0))
    : [];
  setColumn(row, out, 'value', JSON.stringify({ names, hiddenIds }), 'S');
  return true;
}

function mapMetaValue(row: Row, value: string, out: MaskOutput, ctx: BookkeepingContext): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  const extra = Object.keys(record).filter((name) => name !== 'gen' && name !== 'updatedAt');
  if (extra.length) {
    ctx.bumpClass('app_meta_unknown_value_key', extra.length);
    ctx.allowedClear('app_meta.value');
    setColumn(row, out, 'value', '', 'C');
    return true;
  }
  const gen = Number.isFinite(Number(record.gen)) ? Number(record.gen) : 0;
  // C3（安全终审）：updatedAt 属 S 动作，仅接受 ISO 时间形状（产品写入恒为 ISO），
  // 其余形状 fail-closed 置空。
  const updatedAtRaw = typeof record.updatedAt === 'string' ? record.updatedAt : '';
  const updatedAt =
    /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(
      updatedAtRaw,
    )
      ? updatedAtRaw
      : '';
  setColumn(row, out, 'value', JSON.stringify({ gen, updatedAt }), 'S');
  return true;
}

function maskAppMetaValue(
  row: Row,
  key: string,
  value: string,
  out: MaskOutput,
  ctx: BookkeepingContext,
) {
  if (!value) return;
  // 迁移器 source_sha256：64 位源库摘要（可对库文件字典验证）→ 清空（T1-3）。
  if (key === 'source_sha256') {
    setColumn(row, out, 'value', '', 'C');
    ctx.allowedClear('app_meta.value');
    return;
  }
  // 纯计数（纯数字字符串）：无隐私，原样保留（等值检查不收录纯数字）；
  // 含点的版本串不在此列，按自由文本映射。
  if (/^\d+$/.test(value)) return;
  // ISO 时间戳（migrated_at）：无隐私，原样保留。
  if (
    /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)
  ) {
    return;
  }
  if (key === 'subscription_engine_cleanup_v1' && mapCleanupValue(row, value, out, ctx)) return;
  // 订阅名派生键的 {gen,updatedAt} JSON（host-model.ts SubscriptionMeta）：结构键为
  // 产品常量、值为计数与时间，保留（未知键 fail-closed 由 mapMetaValue 处理）。
  if (key.startsWith(APP_META_DERIVED_PREFIX) && mapMetaValue(row, value, out, ctx)) return;
  // 其余固定键/未知键的自由文本：整值映射并计数（fail-closed）。
  // C2（安全终审）：种子只用 rowid——固定键虽是公开常量，但派生键边界路径会
  // 带私名摘要，统一不用原 key 作哈希输入。
  ctx.bumpClass('app_meta_free_text');
  ctx.allowedClear('app_meta.value');
  setColumn(row, out, 'value', mapName(`app-meta-value:${row.__rowid}`, value.length), 'M');
}

export function maskAppMeta(row: Row, ctx: BookkeepingContext): MaskOutput {
  const out = newOutput();
  const key = String(row.key || '');
  const value = String(row.value ?? '');
  if (!key) return out;
  if (key.startsWith(APP_META_DERIVED_PREFIX)) {
    const digestText = key.slice(APP_META_DERIVED_PREFIX.length);
    const mapped = ctx.consistency.subscriptionNameByMetaDigest(digestText);
    if (mapped) {
      // 按映射后的订阅名重派生摘要并保留前缀（host-model.ts metaKey 同形状）。
      const next = `${APP_META_DERIVED_PREFIX}${crypto
        .createHash('sha256')
        .update(mapped, 'utf8')
        .digest('base64url')}`;
      setColumn(row, out, 'key', next, 'S');
      maskAppMetaValue(row, key, value, out, ctx);
      return out;
    }
    // 未知 digest：fail-closed——整键映射 + value 清空并计数。
    ctx.bumpClass('app_meta_unknown_key');
    ctx.allowedClear('app_meta.key');
    ctx.allowedClear('app_meta.value');
    setColumn(row, out, 'key', mapUnknownKey(row), 'S');
    if (value) setColumn(row, out, 'value', '', 'C');
    ctx.note('app_meta', '未知派生键已整键映射并清空 value');
    return out;
  }
  if (!APP_META_FIXED_KEYS.has(key)) {
    // 未知键前缀 fail-closed（T1-2）：整键映射 + value 清空并计数。
    ctx.bumpClass('app_meta_unknown_key');
    ctx.allowedClear('app_meta.key');
    ctx.allowedClear('app_meta.value');
    setColumn(row, out, 'key', mapUnknownKey(row), 'S');
    if (value) setColumn(row, out, 'value', '', 'C');
    ctx.note('app_meta', '未知键已整键映射并清空 value');
    return out;
  }
  setColumn(row, out, 'key', mapFixedKey(key), 'S');
  maskAppMetaValue(row, key, value, out, ctx);
  return out;
}

export function maskAuthSession(row: Row, ctx: BookkeepingContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'id', `auth-session-id:${row.__rowid}`, ctx);
  if (row.username) setColumn(row, out, 'username', 'admin', 'M');
  if (row.token_hash) {
    setColumn(row, out, 'token_hash', sha256Hex(`auth-session-token:${row.__rowid}`), 'R');
  }
  return out;
}

export function maskSchemaMigration(): MaskOutput {
  return newOutput();
}

// A2：六张纯状态表（外键/代码常量枚举/时间戳），最小动作。
export function maskHostAlertState(): MaskOutput {
  return newOutput();
}
export function maskServiceCertNoticeState(): MaskOutput {
  return newOutput();
}
export function maskAggregateExpiryNoticeState(): MaskOutput {
  return newOutput();
}
export function maskMcpAggregateExpiryNoticeState(): MaskOutput {
  return newOutput();
}
export function maskMonitorMaintenanceNotifyState(): MaskOutput {
  return newOutput();
}
export function maskResourceChangeNotifyState(): MaskOutput {
  return newOutput();
}
