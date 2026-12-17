/*
 * 聚合/订阅前端错误与提示文案映射（B 批 3/3）：
 * - R23 全停用 / 引擎不可用 / 引擎错误 / 超时 / 无可用成员 → 中文固定文案；
 * - R20 保存 warning 码 → 中文提醒；
 * - R3/R18 跳过项与原因格式化；
 * - 只读取 ApiError 安全字段，不拼接上游正文或堆栈。
 */
import { ApiError, errorMessage } from './errors';

export type AggregateCopyContext = 'default' | 'preview' | 'download';

const ALL_DISABLED_CODE = 'aggregate_members_all_disabled';

function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isAllDisabledError(error: unknown): boolean {
  if (!isApiError(error)) return false;
  if (error.code === ALL_DISABLED_CODE || error.code === 'all_members_disabled') return true;
  return error.status === 503 && /All Subscriptions Disabled/i.test(error.message);
}

export function isEngineUnavailableError(error: unknown): boolean {
  if (!isApiError(error)) return false;
  return (
    error.status === 503 || error.code === 'unavailable' || error.code === 'engine_unavailable'
  );
}

export function isEngineUpstreamError(error: unknown): boolean {
  return isApiError(error) && (error.status === 502 || error.code === 'upstream_error');
}

export function isEngineTimeoutError(error: unknown): boolean {
  return isApiError(error) && (error.status === 408 || error.code === 'timeout');
}

/** 订阅编辑/详情/预览：已配置但连接失败/超时（502/upstream_error/timeout）同样进入引擎不可用降级态。 */
export function isSubscriptionEngineUnavailableError(error: unknown): boolean {
  return (
    isEngineUnavailableError(error) || isEngineUpstreamError(error) || isEngineTimeoutError(error)
  );
}

export function isProfileNoMembersError(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.code === 'profile_no_members';
}

/** R23 统一错误描述；miss 时回退服务端安全 message。 */
export function aggregateErrorDescription(
  error: unknown,
  context: AggregateCopyContext = 'default',
): string {
  if (isAllDisabledError(error)) {
    return context === 'preview'
      ? '所有成员都停用，无法生成预览；启用任一订阅后重试。'
      : '所有成员都停用，公开链接暂不可用；启用任一成员后重试。';
  }
  if (isEngineUnavailableError(error)) {
    if (context === 'preview') return '订阅引擎不可用，暂时无法生成预览；请稍后重试。';
    if (context === 'download') return '订阅引擎不可用，暂时无法准备订阅链接；请稍后重试。';
    return '订阅引擎不可用，请到设置检查引擎连接后重试。';
  }
  if (isEngineUpstreamError(error)) {
    return '订阅引擎返回错误，暂时无法生成预览；请稍后重试。';
  }
  if (isEngineTimeoutError(error)) return '订阅引擎响应超时，请稍后重试。';
  if (isProfileNoMembersError(error)) return '没有可用成员；请检查订阅与规则集后重试。';
  return errorMessage(error);
}

/** 整包预览/下载的标题映射（其它场景沿用调用方标题）。 */
export function profileErrorTitle(error: unknown, fallback = '生成失败'): string {
  if (isProfileNoMembersError(error)) return '没有可用成员';
  return fallback;
}

/** R20 / R19 聚合保存 warnings 映射；未知下划线码兜底不暴露裸码。 */
export function mapAggregateWarning(warning: unknown): string {
  const raw = String(warning ?? '').trim();
  if (!raw) return '';
  if (raw === 'substore_sync_failed') return '订阅引擎集合同步失败；再次保存可重试。';
  if (raw === 'access_key_sync_failed') return '访问密钥同步失败；公开链接可能不可用，请稍后重试。';
  if (raw === 'access_key_migrate_failed') return '访问密钥迁移失败；请到访问密钥面板检查。';
  if (raw.startsWith('public_link_disabled')) {
    return '公开链接将不可用，请重新设置访问密钥';
  }
  if (/^[a-z0-9_]+$/i.test(raw)) return '操作完成，但有同步提醒；请刷新确认最新状态。';
  return raw;
}

export function mapAggregateWarnings(warnings: unknown[] | null | undefined): string[] {
  return (Array.isArray(warnings) ? warnings : [])
    .map((item) => mapAggregateWarning(item))
    .filter(Boolean);
}

const SKIP_REASON_MAP: Readonly<Record<string, string>> = Object.freeze({
  已停用: '停用',
  已删除或不可用: '不存在或不可用',
  已到期: '到期',
  订阅链接尚未创建: '尚未创建公开链接',
});

export function normalizeSkipReason(reason: unknown): string {
  const text = String(reason ?? '').trim();
  if (!text) return '不可用';
  return SKIP_REASON_MAP[text] || text;
}

interface SkippedLike {
  type?: unknown;
  name?: unknown;
  reason?: unknown;
}

/** 跳过项：字符串原样；对象按 {type,name,reason} 格式化，未知对象不出现 [object Object]。 */
export function formatSkippedItem(item: unknown): string {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '不可用成员';
  const record = item as SkippedLike;
  const reason = normalizeSkipReason(record.reason);
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  const type = typeof record.type === 'string' ? record.type : '';
  if (type === 'subscription') {
    return name ? `订阅「${name}」：${reason}` : `订阅：${reason}`;
  }
  if (type === 'rule') {
    return name ? `规则集「${name}」：${reason}` : `规则集：${reason}`;
  }
  return name ? `不可用成员「${name}」：${reason}` : `不可用成员：${reason}`;
}

/** 成员名称兼容：字符串 / 旧对象 {name}；忽略其它形态，绝不产生 [object Object]。 */
export function memberNameOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, 'name')) return '';
  return typeof record.name === 'string' ? record.name.trim() : '';
}
