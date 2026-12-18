/*
 * 插件系统 MVP 类型与常量（L1 受限转换插件）。
 * 纯类型/常量：不读环境、不访问 DB/文件/网络，不 import node:*。
 */

export const PLUGIN_HOOK = 'rules.output.transform';
export const PLUGIN_API_VERSION = 1;
export const PLUGIN_ENTRY = 'index.mjs';
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;
export const PLUGIN_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
export const PLUGIN_NAME_MAX = 60;
export const PLUGIN_DESCRIPTION_MAX = 200;
export const PLUGIN_VERSION_MAX = 20;
export const PLUGIN_MAX_COUNT = 20;
export const PLUGIN_MAX_BINDINGS = 100;
export const PLUGIN_MANIFEST_MAX_BYTES = 16384;
export const PLUGIN_SOURCE_MAX_BYTES = 262144;
export const PLUGIN_REQUEST_MAX_BYTES = 1048576;
export const PLUGIN_RUNTIME_INPUT_MAX_BYTES = 4194304;
export const PLUGIN_DRY_RUN_INPUT_MAX_BYTES = 262144;
export const PLUGIN_RUNTIME_OUTPUT_MAX_BYTES = 4194304;
export const PLUGIN_TIMEOUT_MS = 2000;
export const PLUGIN_HEAP_LIMIT_MB = 64;
export const PLUGIN_RSS_LIMIT_BYTES = 256 * 1024 * 1024;
export const PLUGIN_GLOBAL_CONCURRENCY = 4;
export const PLUGIN_PER_PLUGIN_CONCURRENCY = 2;
export const PLUGIN_FAILURE_WINDOW_MS = 10 * 60 * 1000;
export const PLUGIN_FAILURE_THRESHOLD = 3;
export const PLUGIN_FAILURE_LOG_WINDOW_MS = 60 * 1000;

export const PLUGIN_MANIFEST_KEYS = [
  'id',
  'name',
  'version',
  'apiVersion',
  'entry',
  'description',
  'hook',
] as const;

export const PLUGIN_ERROR_CATEGORIES = [
  'timeout',
  'crash',
  'invalid_output',
  'output_too_large',
  'input_too_large',
  'busy',
  'runner_error',
] as const;

export type PluginErrorCategory = (typeof PLUGIN_ERROR_CATEGORIES)[number];

export const PLUGIN_RULE_TYPES = ['proxy', 'replacerule', 'tocrule'] as const;
export const PLUGIN_FORMATS = [
  'proxy-list',
  'proxy-sing-box',
  'proxy-adguard',
  'replacerule-legado',
  'tocrule-legado',
] as const;
export const PLUGIN_CONTENT_TYPES = ['text/plain', 'text/yaml', 'application/json'] as const;

export type PluginRuleType = (typeof PLUGIN_RULE_TYPES)[number];
export type PluginFormat = (typeof PLUGIN_FORMATS)[number];
export type PluginContentType = (typeof PLUGIN_CONTENT_TYPES)[number];

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: 1;
  entry: 'index.mjs';
  description: string;
  hook: 'rules.output.transform';
}

export interface PluginInput {
  content: string;
  contentType: PluginContentType;
  ruleType: PluginRuleType;
  format: PluginFormat;
}

export interface PluginLastError {
  category: PluginErrorCategory;
  at: string;
}

export interface PluginBindingView {
  aggregateId: number;
  name: string;
  ruleType: string;
  enabled: boolean;
}

export interface PluginSummary {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  description: string;
  hook: string;
  enabled: boolean;
  autoDisabled: boolean;
  boundCount: number;
  sourceBytes: number;
  lastError: PluginLastError | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginDetail extends PluginSummary {
  source: string;
  bindings: PluginBindingView[];
}

export interface PluginRow {
  id: string;
  name: string;
  version: string;
  api_version: number;
  entry: string;
  description: string;
  hook: string;
  source: string;
  source_bytes: number;
  enabled: number;
  auto_disabled: number;
  last_error_category: string | null;
  last_error_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  bound_count?: number;
}

export interface BoundAggregateRow {
  id: number;
  name: string;
  kind: string;
  config: string | null;
  enabled: number;
}

export interface PluginExecutionResult {
  ok: boolean;
  output?: string;
  errorCategory?: PluginErrorCategory;
  durationMs?: number;
}

export interface PluginDryRunResult {
  ok: boolean;
  output?: string;
  errorCategory?: PluginErrorCategory;
  inputBytes: number;
  outputBytes?: number;
  durationMs: number;
}

export interface PluginPackageValidation {
  manifest: PluginManifest;
  source: string;
  sourceBytes: number;
}

export interface PluginListResponse {
  data: PluginSummary[];
}

export interface PluginDetailResponse {
  data: PluginDetail;
}

export interface PluginOfficialExample {
  manifest: PluginManifest;
  source: string;
}

export interface PluginServiceOptions {
  db: unknown;
  clock?: () => number;
  logger?: unknown;
  auditWriter?: { write(entry: Record<string, unknown>): unknown } | null;
  spawnImpl?: unknown;
  tmpDir?: string;
}

export function isPluginErrorCategory(value: unknown): value is PluginErrorCategory {
  return (
    typeof value === 'string' && (PLUGIN_ERROR_CATEGORIES as readonly string[]).includes(value)
  );
}

export function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}
