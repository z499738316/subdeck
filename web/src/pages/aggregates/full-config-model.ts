/*
 * 订阅聚合「规则配置 / 完整配置」纯函数模型：
 * 六客户端固定顺序、回显/校验/payload/摘要与链接请求形状；不含 React、不发请求、不写存储。
 */
import type { AggregateLinkRequest } from '@/lib/contracts/generated';

export const FULL_CONFIG_CLIENTS = [
  { id: 'mihomo', label: 'Clash / mihomo' },
  { id: 'loon', label: 'Loon' },
  { id: 'surge', label: 'Surge' },
  { id: 'singbox', label: 'sing-box' },
  { id: 'shadowrocket', label: 'Shadowrocket' },
  { id: 'quantumultx', label: 'Quantumult X' },
] as const;

export type FullConfigClient = (typeof FULL_CONFIG_CLIENTS)[number]['id'];

export interface FullConfigTemplateRow {
  id: string;
  client: FullConfigClient;
  url: string;
}

export interface FullConfigPayload {
  templates: Record<string, string>;
}

// eslint-disable-next-line no-control-regex -- 有意检测 C0 控制字符与 DEL
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;
const RAW_SLUG_RE = /^[A-Za-z0-9_-]+$/;
const RAW_TOKEN_QUERY_RE = /^token=[^&?]+$/;
const HTTP_PREFIX_RE = /^https?:\/\//i;
const MAX_URL_LENGTH = 2048;

const CLIENT_IDS = new Set<string>(FULL_CONFIG_CLIENTS.map((client) => client.id));

export function isFullConfigClient(value: unknown): value is FullConfigClient {
  return typeof value === 'string' && CLIENT_IDS.has(value);
}

export function clientLabel(client: FullConfigClient): string {
  return FULL_CONFIG_CLIENTS.find((item) => item.id === client)?.label ?? client;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function templatesOf(config: unknown): Record<string, unknown> {
  return asRecord(asRecord(asRecord(config).fullConfig).templates);
}

/** 回读：固定客户端顺序，忽略未知键、非字符串与空串。 */
export function fullConfigRowsFromConfig(config: unknown): FullConfigTemplateRow[] {
  const templates = templatesOf(config);
  const rows: FullConfigTemplateRow[] = [];
  for (const { id } of FULL_CONFIG_CLIENTS) {
    const value = templates[id];
    if (typeof value !== 'string' || value.trim() === '') continue;
    rows.push({ id: `row-${id}`, client: id, url: value });
  }
  return rows;
}

export function fullConfigUnknownCount(config: unknown): number {
  return Object.keys(templatesOf(config)).filter((key) => !CLIENT_IDS.has(key)).length;
}

function validateRawTemplate(value: string): string {
  if (value.includes('#')) return '地址不能包含 # 片段';
  const queryIndex = value.indexOf('?');
  const path = queryIndex === -1 ? value : value.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : value.slice(queryIndex + 1);
  const slug = path.slice('/raw/'.length);
  if (!RAW_SLUG_RE.test(slug)) return '仅支持 /raw/<slug>（可带 ?token=）';
  if (query !== '' && !RAW_TOKEN_QUERY_RE.test(query)) return '/raw 地址只允许带 token 参数';
  return '';
}

function validateHttpTemplate(value: string): string {
  if (value.includes('#')) return '地址不能包含 # 片段';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return '地址格式无效';
  }
  if (url.username || url.password) return '外部地址不能包含账号密码';
  return '';
}

/** 单行校验：返回中文错误文案；空串表示合法或空 URL（忽略）。文案不拼接 URL/token。 */
export function validateFullConfigUrl(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  if (CONTROL_CHARS_RE.test(value)) return '不能包含控制字符';
  if (value.length > MAX_URL_LENGTH) return '地址过长（最多 2048 个字符）';
  if (WHITESPACE_RE.test(value)) return '不能包含空白字符';
  if (value.startsWith('/raw/')) return validateRawTemplate(value);
  if (HTTP_PREFIX_RE.test(value)) return validateHttpTemplate(value);
  return '仅支持 /raw/<slug> 或 http(s):// 地址';
}

/** 逐行校验错误：key 为行 id，空 URL 不报错。 */
export function fullConfigRowErrors(
  rows: readonly FullConfigTemplateRow[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const row of rows) {
    if (!row.url.trim()) continue;
    const message = validateFullConfigUrl(row.url);
    if (message) errors[row.id] = message;
  }
  return errors;
}

/** 保存前错误列表：`{label}：{message}`，按行顺序。 */
export function fullConfigValidationErrors(rows: readonly FullConfigTemplateRow[]): string[] {
  const errors = fullConfigRowErrors(rows);
  const lines: string[] = [];
  for (const row of rows) {
    const message = errors[row.id];
    if (message) lines.push(`${clientLabel(row.client)}：${message}`);
  }
  return lines;
}

/** 提交 payload：固定顺序、trim、丢弃空 URL/未知/重复；无模板时返回 `{ templates: {} }`。 */
export function fullConfigPayload(rows: readonly FullConfigTemplateRow[]): FullConfigPayload {
  const byClient = new Map<FullConfigClient, string>();
  for (const row of rows) {
    const url = row.url.trim();
    if (!url || !isFullConfigClient(row.client) || byClient.has(row.client)) continue;
    byClient.set(row.client, url);
  }
  const templates: Record<string, string> = {};
  for (const { id } of FULL_CONFIG_CLIENTS) {
    const url = byClient.get(id);
    if (url) templates[id] = url;
  }
  return { templates };
}

function clientListFromRows(
  rows: readonly FullConfigTemplateRow[],
): Array<{ id: FullConfigClient; label: string }> {
  const { templates } = fullConfigPayload(rows);
  return FULL_CONFIG_CLIENTS.filter((client) => templates[client.id] !== undefined).map(
    (client) => ({ id: client.id, label: client.label }),
  );
}

export function fullConfigSummaryText(rows: readonly FullConfigTemplateRow[]): string {
  const clients = clientListFromRows(rows);
  if (!clients.length) return '未配置完整配置模板';
  const labels = clients.map((client) => client.label);
  const shown = labels.slice(0, 3).join('、');
  const suffix = labels.length > 3 ? ` 等 ${labels.length} 个` : '';
  return `${labels.length} 个客户端：${shown}${suffix}`;
}

export function fullConfigClientList(
  config: unknown,
): Array<{ id: FullConfigClient; label: string }> {
  const templates = templatesOf(config);
  const list: Array<{ id: FullConfigClient; label: string }> = [];
  for (const { id, label } of FULL_CONFIG_CLIENTS) {
    const value = templates[id];
    if (typeof value === 'string' && value.trim() !== '') list.push({ id, label });
  }
  return list;
}

const LINK_REQUESTS: Record<FullConfigClient, AggregateLinkRequest> = {
  mihomo: { full: 'mihomo' },
  loon: { full: 'loon' },
  surge: { full: 'surge' },
  singbox: { full: 'singbox' },
  shadowrocket: { full: 'shadowrocket' },
  quantumultx: { full: 'quantumultx' },
};

/** 完整配置链接请求：仅含 `full` 单字段，返回模块稳定引用供 hook 依赖。 */
export function fullConfigLinkRequest(client: FullConfigClient): AggregateLinkRequest {
  return LINK_REQUESTS[client];
}

export function fullConfigLinkPath(publicPath: string, client: FullConfigClient): string {
  return `${publicPath}?full=1&target=${client}`;
}

/** 后端 422 行错误列表：按固定客户端顺序转 `{label}：{message}`。 */
export function fullConfigErrorLines(errors: Record<string, string>): string[] {
  const lines: string[] = [];
  for (const { id, label } of FULL_CONFIG_CLIENTS) {
    const message = errors[id];
    if (message) lines.push(`${label}：${message}`);
  }
  return lines;
}

/** 切换行客户端；目标客户端已被其它行占用时忽略（保持原值），不抛错。 */
export function setRowClient(
  rows: readonly FullConfigTemplateRow[],
  rowId: string,
  client: FullConfigClient,
): FullConfigTemplateRow[] {
  const row = rows.find((item) => item.id === rowId);
  if (!row || row.client === client) return rows as FullConfigTemplateRow[];
  if (rows.some((item) => item.id !== rowId && item.client === client)) {
    return rows as FullConfigTemplateRow[];
  }
  return rows.map((item) => (item.id === rowId ? { ...item, client } : item));
}

export function firstAvailableClient(
  rows: readonly FullConfigTemplateRow[],
): FullConfigClient | null {
  const used = new Set(rows.map((row) => row.client));
  return FULL_CONFIG_CLIENTS.find((client) => !used.has(client.id))?.id ?? null;
}

export function nextFullConfigRowId(rows: readonly FullConfigTemplateRow[]): string {
  let n = rows.length + 1;
  while (rows.some((row) => row.id === `row-${n}`)) n += 1;
  return `row-${n}`;
}
