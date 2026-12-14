// 敏感键判定：键名 lower + 去 `-`/`_`/空白 归一化，供 JSON/文本扫描/等值检查共用。
// 基础集合与 src/modules/b3b/resources/versions/redact.js 的 SENSITIVE_JSON_KEYS / SENSITIVE_URL_PARAMS 保持同步；
// 不直接 import 业务模块，由测试静态对齐。

export function normalizeKey(key: unknown): string {
  return String(key ?? '')
    .toLowerCase()
    .replace(/[-_\s]/g, '');
}

// 与 src/modules/b3b/resources/versions/redact.js 一一对应；测试会从源码抽取键名做静态覆盖断言。
const VERSIONS_JSON_KEYS = [
  'header',
  'headers',
  'authorization',
  'cookie',
  'set-cookie',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'auth_token',
  'apiKey',
  'x-api-key',
  'accessKey',
  'secret',
  'client_secret',
  'private_key',
  'password',
  'passwd',
  'session',
  'sessionId',
  'csrf_token',
  'source_url',
  'loginUrl',
];
const VERSIONS_URL_PARAMS = [
  'token',
  'access_token',
  'api_key',
  'apikey',
  'key',
  'auth',
  'password',
  'secret',
  'sig',
  'signature',
];
// 文本/OPML/YAML/MCP 场景额外覆盖的短键；均为高置信凭据名。
const EXTRA_KEYS = [
  'value',
  'cwd',
  'command',
  'key',
  'auth',
  'pass',
  'pwd',
  'sig',
  'signature',
  'uuid',
  'shortid',
  'obfspassword',
  'psk',
  'credential',
  'credentials',
  'sessiontoken',
  'headername',
  'headervalue',
];
const SENSITIVE_KEY_EXACT = new Set(
  [...VERSIONS_JSON_KEYS, ...VERSIONS_URL_PARAMS, ...EXTRA_KEYS].map(normalizeKey),
);
const SENSITIVE_KEY_PREFIXES = [
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'accesskey',
  'privatekey',
  'signingsecret',
  'csrftoken',
  'header',
  'credential',
];
const SENSITIVE_KEY_SUFFIXES = [
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'accesskey',
  'privatekey',
  'signingsecret',
  'credential',
];

export function isSensitiveKey(key: unknown): boolean {
  const name = normalizeKey(key);
  if (!name) return false;
  if (SENSITIVE_KEY_EXACT.has(name)) return true;
  if (SENSITIVE_KEY_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
  return SENSITIVE_KEY_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

// 供测试核对覆盖范围：导出只读键清单（不含任何值）。
export const SENSITIVE_KEY_SAMPLES = Object.freeze([...SENSITIVE_KEY_EXACT]);
