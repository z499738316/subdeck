import { ApiError, errorMessage, fieldErrorMap } from '@/lib/errors';
import type { FormErrorItem } from '@/components/common/form-error-summary';
import type { StatusChipTone } from '@/components/common/status-chip';
import { utf8ByteLength } from './plugin-dry-run-model';

export * from './plugin-dry-run-model';

export const PLUGIN_MAX_COUNT = 20;
export const PLUGIN_MAX_BINDINGS = 100;
export const PLUGIN_PACKAGE_MAX_BYTES = 1048576;
export const PLUGIN_SOURCE_MAX_BYTES = 262144;
export const OFFICIAL_EXAMPLE_ID = 'rules-append-example';
export const OFFICIAL_EXAMPLE_SCOPE_TEXT =
  '仅纯文本代理规则（proxy-list + text/plain）追加两条示例规则；YAML、sing-box、AdGuard、Legado 原样返回。';
export const FILE_TOO_LARGE_ERROR = '文件超过 1 MiB 上限';
export const FILE_READ_ERROR = '文件读取失败，请重试';
export const PACKAGE_TOO_LARGE_ERROR = '包内容超过 1 MiB 上限';

export type PluginStatusKey = 'enabled' | 'auto-disabled' | 'disabled';

export interface PluginStatusInfo {
  status: PluginStatusKey;
  label: string;
  tone: StatusChipTone;
  title?: string;
}

/** 状态优先级：启用 > 自动停用 > 停用；文案不带「已」。 */
export function pluginStatusOf(plugin: {
  enabled: boolean;
  autoDisabled: boolean;
}): PluginStatusInfo {
  if (plugin.enabled) return { status: 'enabled', label: '启用', tone: 'success' };
  if (plugin.autoDisabled) {
    return {
      status: 'auto-disabled',
      label: '自动停用',
      tone: 'warn',
      title: '连续失败后自动停用',
    };
  }
  return { status: 'disabled', label: '停用', tone: 'neutral' };
}

export const ERROR_CATEGORY_LABELS: Record<string, string> = {
  timeout: '执行超时',
  crash: '执行崩溃',
  invalid_output: '输出无效',
  output_too_large: '输出过大',
  input_too_large: '输入过大',
  busy: '并发繁忙',
  runner_error: '运行器异常',
};

/** 错误类别只映射为安全中文短句；未知/空回落「执行失败」。 */
export function errorCategoryLabel(category: string | null | undefined): string {
  if (!category) return '执行失败';
  return ERROR_CATEGORY_LABELS[category] ?? '执行失败';
}

const RULE_TYPE_LABELS: Record<string, string> = {
  proxy: '代理规则',
  replace: '书源净化',
  replacerule: '书源净化',
  toc: '书源目录',
  tocrule: '书源目录',
};

/** 兼容聚合自身 ruleType（proxy|replace|toc）与格式 ruleType（proxy|replacerule|tocrule）。 */
export function ruleTypeLabel(ruleType: string | null | undefined): string {
  if (!ruleType) return '规则聚合';
  return RULE_TYPE_LABELS[ruleType] ?? '规则聚合';
}

export function isOfficialExamplePlugin(id: string): boolean {
  return id === OFFICIAL_EXAMPLE_ID;
}

export function officialScopeText(): string {
  return OFFICIAL_EXAMPLE_SCOPE_TEXT;
}

export interface ManifestSummary {
  name: string;
  id: string;
  version: string;
  hookText: string;
  hookTitle?: string;
  description?: string;
  sourceBytes?: number;
  sourceTooLarge: boolean;
}

const KNOWN_HOOK_TEXT = '规则输出转换（rules.output.transform）';

export function truncateChars(value: string, max: number): string {
  const chars = [...value];
  if (chars.length <= max) return value;
  return `${chars.slice(0, max).join('')}…`;
}

export function hookDisplay(value: unknown): { text: string; title?: string } {
  if (typeof value !== 'string' || !value.trim()) return { text: '—' };
  if (value === 'rules.output.transform') return { text: KNOWN_HOOK_TEXT };
  const text = truncateChars(value, 48);
  return text === value ? { text } : { text, title: value };
}

function displayString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value : '—';
}

export function buildManifestSummary(
  manifest: Record<string, unknown>,
  source: unknown,
): ManifestSummary {
  const hook = hookDisplay(manifest.hook);
  const sourceBytes = typeof source === 'string' ? utf8ByteLength(source) : undefined;
  const description =
    typeof manifest.description === 'string' && manifest.description.trim()
      ? manifest.description
      : undefined;
  return {
    name: displayString(manifest.name),
    id: displayString(manifest.id),
    version: displayString(manifest.version),
    hookText: hook.text,
    hookTitle: hook.title,
    description,
    sourceBytes,
    sourceTooLarge: sourceBytes !== undefined && sourceBytes > PLUGIN_SOURCE_MAX_BYTES,
  };
}

export type PackageInspection =
  | { state: 'empty'; bytes: number }
  | { state: 'too-large' | 'invalid-json' | 'missing-manifest'; bytes: number; error: string }
  | {
      state: 'ok';
      bytes: number;
      parsed: Record<string, unknown>;
      summary: ManifestSummary;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 包预检只做大小与 JSON 结构；manifest 字段/源码大小规则交服务端 422。 */
export function inspectPluginPackage(text: string): PackageInspection {
  const bytes = utf8ByteLength(text);
  if (!text.trim()) return { state: 'empty', bytes };
  if (bytes > PLUGIN_PACKAGE_MAX_BYTES) {
    return { state: 'too-large', bytes, error: PACKAGE_TOO_LARGE_ERROR };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: 'invalid-json', bytes, error: '包内容不是有效 JSON' };
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.manifest)) {
    return { state: 'missing-manifest', bytes, error: '包内容缺少 manifest' };
  }
  return {
    state: 'ok',
    bytes,
    parsed,
    summary: buildManifestSummary(parsed.manifest, parsed.source),
  };
}

const INSTALL_FIELD_LABELS: Record<string, string> = {
  'body.manifest.id': '插件 ID',
  'body.manifest.name': '名称',
  'body.manifest.version': '版本',
  'body.manifest.apiVersion': '接口版本',
  'body.manifest.entry': '入口文件',
  'body.manifest.description': '描述',
  'body.manifest.hook': '扩展点',
  'body.manifest': '清单',
  'body.source': '源码',
  'body.acknowledgeRisk': '风险确认',
  body: '请求体',
};

const DRY_RUN_FIELD_LABELS: Record<string, string> = {
  'body.content': '样例内容',
  'body.contentType': '内容类型',
  'body.format': '输出格式',
  body: '请求体',
};

function mapFieldErrorsWith(error: unknown, labels: Record<string, string>): FormErrorItem[] {
  const mapped = fieldErrorMap(error);
  const entries = Object.entries(mapped);
  if (!entries.length) {
    return [{ field: 'body', label: '请求体', message: errorMessage(error) }];
  }
  return entries.map(([path, message]) => ({
    field: path,
    label: labels[path] ?? '其他参数',
    message,
  }));
}

export function mapInstallFieldErrors(error: unknown): FormErrorItem[] {
  return mapFieldErrorsWith(error, INSTALL_FIELD_LABELS);
}

export function mapDryRunFieldErrors(error: unknown): FormErrorItem[] {
  return mapFieldErrorsWith(error, DRY_RUN_FIELD_LABELS);
}

export function dryRunFieldErrorsOf(error: unknown): {
  content?: string;
  contentType?: string;
  format?: string;
} {
  const mapped = fieldErrorMap(error);
  return {
    content: mapped['body.content'],
    contentType: mapped['body.contentType'],
    format: mapped['body.format'],
  };
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function errorStatus(error: unknown): number {
  if (isApiError(error)) return error.status;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : 0;
}

export function errorCode(error: unknown): string {
  if (isApiError(error)) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

export function rateLimitMessage(error: unknown): string {
  const retryAfter = isApiError(error) ? error.retryAfterSeconds : 0;
  return retryAfter > 0 ? `操作过于频繁，请 ${retryAfter} 秒后重试` : '操作过于频繁，请稍后重试';
}

export function pluginNotFoundMessage(): string {
  return '插件不存在，可能在其他页面删除';
}

const AGGREGATE_CONFLICT_MESSAGE =
  '所选聚合中存在其他插件的绑定；每个聚合只能绑定一个插件，请调整后重试。';

/** 安装/更新对话框的非 422 错误固定文案。 */
export function packageRequestError(
  error: unknown,
  mode: 'install' | 'official' | 'update',
): string | null {
  const status = errorStatus(error);
  const code = errorCode(error);
  if (status === 409 && code === 'plugin_exists') return '同 ID 插件存在，可在详情中更新';
  if (status === 409 && code === 'plugin_limit_reached') {
    return '插件数量达到 20 个上限，请先卸载不用的插件';
  }
  if (status === 413 || code === 'payload_too_large') return PACKAGE_TOO_LARGE_ERROR;
  if (status === 415 || code === 'unsupported_media_type') return '仅支持 JSON 包';
  if (status === 429) return rateLimitMessage(error);
  if (mode === 'update' && status === 404) return pluginNotFoundMessage();
  return errorMessage(error);
}

/** 启用/停用/卸载确认框错误文案。 */
export function confirmErrorMessage(error: unknown): string {
  const status = errorStatus(error);
  if (status === 404) return pluginNotFoundMessage();
  if (status === 409 && errorCode(error) === 'plugin_no_bindings') {
    return '先绑定至少一个规则聚合再启用';
  }
  if (status === 429) return rateLimitMessage(error);
  return errorMessage(error);
}

export function bindingErrorMessage(error: unknown): string {
  const status = errorStatus(error);
  if (status === 409 && errorCode(error) === 'plugin_aggregate_conflict') {
    return AGGREGATE_CONFLICT_MESSAGE;
  }
  if (status === 422) {
    const values = Object.values(fieldErrorMap(error));
    if (values.length) return `绑定：${values.join('；')}`;
    return '绑定选择无效，请重新选择。';
  }
  if (status === 404) return pluginNotFoundMessage();
  if (status === 429) return rateLimitMessage(error);
  return errorMessage(error);
}

/** 试运行非 422 请求错误固定文案。 */
export function dryRunRequestError(error: unknown): string {
  const status = errorStatus(error);
  const code = errorCode(error);
  if (status === 413 || code === 'payload_too_large') return '样例内容超过 256 KiB 上限';
  if (status === 415 || code === 'unsupported_media_type') return '仅支持 JSON 请求';
  if (status === 404) return pluginNotFoundMessage();
  if (status === 429) return rateLimitMessage(error);
  return errorMessage(error);
}

export function isNotFoundError(error: unknown): boolean {
  return errorStatus(error) === 404;
}

/** 绑定选择按数字升序去重，便于提交与比较无变化。 */
export function sortedBindingIds(ids: Iterable<number>): number[] {
  return [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0).sort((a, b) => a - b);
}

export function sameBindingIds(selected: Iterable<number>, current: readonly number[]): boolean {
  const left = sortedBindingIds(selected);
  const right = sortedBindingIds(current);
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export interface BindingAggregateOption {
  id: number;
  name: string;
  ruleType: string;
  enabled: boolean;
}

/** 聚合列表项窄化为绑定选择项：只读 id/name/enabled/config.ruleType。 */
export function toBindingAggregateOption(item: {
  id: number;
  name: string;
  enabled: boolean;
  config: unknown;
}): BindingAggregateOption {
  const config =
    item.config && typeof item.config === 'object' && !Array.isArray(item.config)
      ? (item.config as Record<string, unknown>)
      : {};
  const ruleType = typeof config.ruleType === 'string' ? config.ruleType : '';
  return { id: item.id, name: item.name, ruleType, enabled: item.enabled };
}

export function bindingsConfirmDescription(ids: readonly number[]): string {
  const base = '插件当前启用；保存后后续公开请求立即按新绑定转换。';
  return ids.length === 0 ? `${base} 清空绑定后公开输出保持原文，插件保持启用。` : base;
}

export function bindingListDescription(boundCount: number, name: string): string {
  if (boundCount > 0) {
    return `删除插件「${name}」和全部 ${boundCount} 个聚合绑定，无法恢复；绑定聚合的公开输出恢复原文。`;
  }
  return `删除插件「${name}」，无法恢复。`;
}

/** 更新对话框预填：当前详情构造冻结 manifest 形状的包文本。 */
export function buildUpdatePackageText(plugin: {
  id: string;
  name: string;
  version: string;
  description: string;
  hook: string;
  source: string;
}): string {
  return JSON.stringify(
    {
      manifest: {
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        apiVersion: 1,
        entry: 'index.mjs',
        description: plugin.description,
        hook: plugin.hook,
      },
      source: plugin.source,
    },
    null,
    2,
  );
}

export function officialPackageText(example: { manifest: unknown; source: string }): string {
  return JSON.stringify({ manifest: example.manifest, source: example.source }, null, 2);
}
