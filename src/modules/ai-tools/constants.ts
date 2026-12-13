/**
 * AI 工具共用常量。
 *
 * 数值与旧 src/ai-tools.js 完全一致，拆分只为满足新模块的文件规模门禁。
 */
export const FETCH_MAX_BYTES = 2 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 20_000;
export const MAX_TOOL_CONTENT_CHARS = 120000;
export const MAX_LISTED_RESOURCES = 30;
export const MAX_LISTED_AGGREGATES = 25;
export const MAX_RESOURCE_REFS = 50;
export const HEALTH_MAX_SITES = 12;
export const HEALTH_DEFAULT_SITES = 6;
export const HEALTH_TIMEOUT_MS = 8000;
export const HEALTH_MAX_BYTES = 512 * 1024;
export const HEALTH_CONCURRENCY = 4;
export const FETCH_RAW_DEFAULT_BYTES = 256 * 1024;
export const FETCH_RAW_MAX_BYTES = 1024 * 1024;
export const FETCH_RAW_MAX_REDIRECTS = 5;
export const INSPECT_OUTPUT_MAX_CHARS = 20000;
export const WEB_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
export const WEB_SEARCH_CACHE_MAX = 100;
export const WEB_SEARCH_TIMEOUT_MS = 10000;

/**
 * 公开访问日志类型白名单，值必须与 src/modules/logs/queries/filters.js 的
 * ACCESS_KINDS 保持一致（该文件属于 src/logs.js 私有目录，不能直接 import）。
 * 工具只把它用于入参过滤与 schema enum。
 */
export const ACCESS_KINDS = [
  'subscription',
  'rules',
  'replacerule',
  'tocrule',
  'tvbox',
  'booksource',
  'raw',
  'ai',
  'family',
];
