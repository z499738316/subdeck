/*
 * B5b MCP 文本清洗：审计 targetName、错误 details、历史 lastError 一律去控制字符、
 * 限长并脱敏 URL/凭据；绝不把 Token/密文/完整上游地址写进响应或审计。
 */
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL

export const MAX_AUDIT_NAME = 100;
export const MAX_TOOL_NAME = 128;
export const MAX_LAST_ERROR = 200;

export function clampText(value, max = 200) {
  return String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

export function auditName(value, max = MAX_AUDIT_NAME) {
  return clampText(value, max);
}

/** 工具名/参数键名进入 details 前清洗；保留常用 ASCII 标识符字符。 */
export function sanitizeToolName(value) {
  return clampText(value, MAX_TOOL_NAME).replace(/[^A-Za-z0-9._:-]/g, '_');
}

// 凭据赋值（含 JSON 引号形态）：authorization: token xxx、api_key=xxx、cookie: xxx。
const CREDENTIAL_PATTERN =
  /\b(authorization|cookie|set-cookie|token|access[_-]?token|refresh[_-]?token|api[-_]?key|secret|password|passwd)\b["']?\s*[:=]\s*["']?(?:(?:bearer|basic|digest|token)\s+)?[^\s&,;"']+/gi;
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic|Digest)\s+[^\s,;]+/gi;
const USERINFO_PATTERN = /\/\/[^/@\s]+@/g;
const URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
// host:port 覆盖裸 IP、单标签主机名与域名；不含 scheme 时也必须脱敏。
const HOST_PORT_PATTERN = /\b[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?:\d{1,5}\b/g;
const BRACKET_IPV6_PATTERN = /\[[0-9A-Fa-f:]+\](?::\d{1,5})?/g;
const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const BARE_IPV6_PATTERN = /\b(?:[0-9A-Fa-f]{1,4}:){2,7}[0-9A-Fa-f]{1,4}\b/g;
const DOMAIN_PATTERN = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b/gi;
const LOCALHOST_PATTERN = /\blocalhost\b/gi;
// 单标签主机名常见形态（internal-host / my-server）；普通英文词通常不带连字符。
const HYPHEN_HOST_PATTERN = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/gi;
const HOST_ASSIGNMENT_PATTERN =
  /\b(host|hostname|server|upstream|address|endpoint|connect|dial|resolve|resolved|resolving)\b["']?\s*[:=]\s*["']?[a-z0-9][a-z0-9-]{0,254}\b/gi;

/**
 * 上游错误/历史 lastError 脱敏（管理响应与 MCP 客户端错误体共用）：
 * - 凭据赋值、Bearer/Basic/Digest、URL userinfo 与绝对 URL；
 * - 裸 IPv4/IPv6、host:port、域名、localhost、连字符单标签主机名；
 * - 去控制字符并限长。无法从普通 prose 中区分的不带符号单标签主机名
 *   （如裸 `intranet`）仍属已知残余，见报告。
 */
export function sanitizeUpstreamMessage(value, max = MAX_LAST_ERROR) {
  let text = String(value ?? '');
  text = text.replace(CREDENTIAL_PATTERN, '$1=[redacted]');
  text = text.replace(AUTH_SCHEME_PATTERN, '$1 [redacted]');
  text = text.replace(USERINFO_PATTERN, '//[redacted]@');
  text = text.replace(URL_PATTERN, '[url]');
  text = text.replace(HOST_PORT_PATTERN, '[host]');
  text = text.replace(BRACKET_IPV6_PATTERN, '[ip]');
  text = text.replace(IPV4_PATTERN, '[ip]');
  text = text.replace(BARE_IPV6_PATTERN, '[ip]');
  text = text.replace(DOMAIN_PATTERN, '[host]');
  text = text.replace(LOCALHOST_PATTERN, '[host]');
  text = text.replace(HYPHEN_HOST_PATTERN, '[host]');
  text = text.replace(HOST_ASSIGNMENT_PATTERN, '$1=[host]');
  text = text.replace(/\b(?:sk|sdk)_[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  return clampText(text, max);
}

/** 审计参数摘要：只保留键名，绝不记录值。 */
export function argumentKeys(args, max = 12) {
  const value = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  return Object.keys(value)
    .slice(0, max)
    .map((key) => clampText(key, 64));
}
