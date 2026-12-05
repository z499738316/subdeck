import type { KeyValueRow } from '@/components/common/key-value-editor';
import type { JsonObject } from '@/lib/types';
import type { McpServer, McpServerListResponse } from '@/components/mcp/types';
import type { LampStatus } from '@/components/common/status-lamp';
import { formatRelative } from '@/lib/format';

export const MCP_NAME_MAX = 60;
export const MCP_SLUG_MAX = 56;
export const MCP_COMMAND_MAX = 512;
export const MCP_ARGS_MAX = 50;
const MCP_ARG_MAX = 2048;
const MCP_ARGS_TOTAL_MAX = 8192;
const MCP_URL_MAX = 2048;

const MCP_VALUE_MAX = 4096;
const MCP_TIMEOUT_DEFAULT = 60;
export const MCP_TIMEOUT_MIN = 1;
export const MCP_TIMEOUT_MAX = 300;

export const MCP_TRANSPORTS = [
  { value: 'stdio', label: 'stdio', hint: '本地子进程，通过 stdin/stdout 通信' },
  { value: 'http', label: 'HTTP', hint: 'Streamable HTTP，可复制直连地址' },
  { value: 'sse', label: 'SSE', hint: 'Server-Sent Events 长连接' },
  { value: 'ws', label: 'WebSocket', hint: 'ws / wss 长连接' },
] as const;

export type McpTransport = (typeof MCP_TRANSPORTS)[number]['value'];

const RESERVED_SLUGS = new Set([
  'subdeck',
  'api',
  'deck',
  'mcp',
  'sub',
  'rules',
  'tvbox',
  'booksource',
  'profile',
  'cc',
  'raw',
  'opml',
  'assets',
  'favicon.ico',
]);

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const SLUG_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** 前端只做即时提示，最终 slug 由后端统一校验/生成；这里不做随机或静默截断。 */
export function slugifyMcpName(name: string): string {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MCP_SLUG_MAX)
    .replace(/-+$/g, '');
}

export function validateMcpSlug(value: string): string | null {
  const slug = value.trim();
  if (!slug) return null;
  if (slug.length > MCP_SLUG_MAX) return `slug 不能超过 ${MCP_SLUG_MAX} 个字符`;
  if (!SLUG_SHAPE.test(slug)) {
    return 'slug 需为小写字母/数字，可含连字符，首尾不能为连字符';
  }
  if (RESERVED_SLUGS.has(slug)) return '该 slug 是系统保留字，请换一个';
  return null;
}

export function parseArgs(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface ServerFormState {
  name: string;
  slug: string;
  transport: McpTransport;
  transportTouched: boolean;
  command: string;
  argsText: string;
  argsTouched: boolean;
  cwd: string;
  url: string;
  allowPrivate: boolean;
  timeout: string;
  enabled: boolean;
  directEnabled: boolean;
  envRows: KeyValueRow[];
  headerRows: KeyValueRow[];
  envKeys: string[];
  headerKeys: string[];
  envRemoved: string[];
  headerRemoved: string[];
  envReplacing: string[];
  headerReplacing: string[];
}

export function initServerForm(server: McpServer | null): ServerFormState {
  const transport = MCP_TRANSPORTS.some((item) => item.value === server?.transport)
    ? (server?.transport as McpTransport)
    : 'stdio';
  const envKeys = server?.envKeys ?? [];
  const headerKeys = server?.headerKeys ?? [];
  return {
    name: server?.name ?? '',
    slug: server?.slug ?? '',
    transport,
    transportTouched: false,
    command: server?.command ?? '',
    argsText: (server?.args ?? []).join('\n'),
    argsTouched: false,
    cwd: '',
    url: '',
    allowPrivate: Boolean(server?.allowPrivate),
    timeout: String(server?.timeout ?? MCP_TIMEOUT_DEFAULT),
    enabled: server ? Boolean(server.enabled) : true,
    directEnabled: server ? Boolean(server.directEnabled) : false,
    envRows: envKeys.map((key) => ({ key, value: '', hasValue: true })),
    headerRows: headerKeys.map((key) => ({ key, value: '', hasValue: true })),
    envKeys,
    headerKeys,
    envRemoved: [],
    headerRemoved: [],
    envReplacing: [],
    headerReplacing: [],
  };
}

export function formSignature(form: ServerFormState): string {
  return JSON.stringify(form);
}

export interface PairBuild {
  pairs: JsonObject[];
  error: string | null;
}

/** 三态载荷：{key}=保持、{key,value}=替换/新增、{key,remove:true}=清除。 */
function buildPairPayload(
  rows: KeyValueRow[],
  originalKeys: string[],
  removedKeys: string[],
  label: string,
  caseInsensitive: boolean,
): PairBuild {
  const norm = (key: string) => (caseInsensitive ? key.toLowerCase() : key);
  const original = new Set(originalKeys.map(norm));
  const seen = new Set<string>();
  const present = new Set<string>();
  const pairs: JsonObject[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const key = row.key.trim();
    if (!key) {
      if (row.value.trim()) return { pairs: [], error: `${label}第 ${index + 1} 行缺少键名` };
      continue;
    }
    const compareKey = norm(key);
    if (seen.has(compareKey)) return { pairs: [], error: `${label}键名「${key}」重复` };
    seen.add(compareKey);
    present.add(compareKey);
    const isKept = original.has(compareKey) && row.hasValue === true;
    if (isKept) {
      pairs.push({ key });
      continue;
    }
    if (!original.has(compareKey)) {
      const keyRe = label === '环境变量' ? ENV_KEY_RE : HEADER_KEY_RE;
      if (!keyRe.test(key)) return { pairs: [], error: `${label}键名「${key}」格式不合法` };
    }
    if (!row.value.trim()) return { pairs: [], error: `${label}键名「${key}」的值不能为空` };
    if (row.value.length > MCP_VALUE_MAX) {
      return { pairs: [], error: `${label}键名「${key}」的值不能超过 ${MCP_VALUE_MAX} 个字符` };
    }
    pairs.push({ key, value: row.value });
  }
  for (const key of removedKeys) {
    if (!present.has(norm(key))) pairs.push({ key, remove: true });
  }
  return { pairs, error: null };
}

/** env/headers 键名不在 3.0 视图回显；未填写时省略字段，避免把已存密钥清空。 */
function hasPairRows(rows: KeyValueRow[]): boolean {
  return rows.some((row) => Boolean(row.key.trim() || row.value.trim()));
}

export interface ServerPayloadResult {
  payload: JsonObject;
  errors: Record<string, string>;
  slugChanged: boolean;
}

function buildStdioPayload(
  form: ServerFormState,
  editing: boolean,
  transportChanged: boolean,
  errors: Record<string, string>,
  payload: JsonObject,
): void {
  const command = form.command.trim();
  if (command) {
    if (command.length > MCP_COMMAND_MAX) errors.command = `命令不能超过 ${MCP_COMMAND_MAX} 个字符`;
    else payload.command = command;
  } else if (!editing || transportChanged) {
    errors.command = 'stdio 服务器必须填写命令';
  }
  const cwd = form.cwd.trim();
  if (cwd) payload.cwd = cwd;
  if (!form.argsTouched && editing && !transportChanged) return;
  const args = parseArgs(form.argsText);
  if (args.length > MCP_ARGS_MAX) errors.args = `参数最多 ${MCP_ARGS_MAX} 个`;
  else if (args.some((arg) => arg.length > MCP_ARG_MAX)) {
    errors.args = `每个参数不能超过 ${MCP_ARG_MAX} 个字符`;
  } else if (args.reduce((total, arg) => total + arg.length, 0) > MCP_ARGS_TOTAL_MAX) {
    errors.args = '参数总长度不能超过 8 KB';
  } else payload.args = args;
}

function buildRemotePayload(
  form: ServerFormState,
  editing: boolean,
  transportChanged: boolean,
  errors: Record<string, string>,
  payload: JsonObject,
): void {
  const url = form.url.trim();
  if (url) {
    if (url.length > MCP_URL_MAX) errors.url = `URL 不能超过 ${MCP_URL_MAX} 个字符`;
    else {
      const scheme = form.transport === 'ws' ? /^wss?:/i : /^https?:/i;
      if (!scheme.test(url)) {
        errors.url =
          form.transport === 'ws' ? 'WebSocket 只支持 ws/wss 地址' : 'URL 只支持 http/https';
      } else payload.url = url;
    }
  } else if (!editing || transportChanged) {
    errors.url = '远程 MCP 必须填写 URL';
  }
  payload.allowPrivate = form.allowPrivate;
  const headers = buildPairPayload(
    form.headerRows,
    form.headerKeys,
    form.headerRemoved,
    '请求头',
    true,
  );
  if (headers.error) errors.headers = headers.error;
  else if (!editing || hasPairRows(form.headerRows)) payload.headers = headers.pairs;
}

export function buildServerPayload(
  form: ServerFormState,
  initial: McpServer | null,
): ServerPayloadResult {
  const errors: Record<string, string> = {};
  const payload: JsonObject = {};
  const editing = Boolean(initial);
  const name = form.name.trim();
  if (!name) errors.name = '名称不能为空';
  else if (name.length > MCP_NAME_MAX) errors.name = `名称不能超过 ${MCP_NAME_MAX} 个字符`;
  payload.name = name;
  payload.transport = form.transport;
  payload.enabled = form.enabled;
  payload.directEnabled = form.directEnabled;
  const slug = form.slug.trim();
  const slugError = validateMcpSlug(slug);
  if (slugError) errors.slug = slugError;
  else if (slug) payload.slug = slug;
  const timeout = Number(form.timeout);
  if (!Number.isInteger(timeout) || timeout < MCP_TIMEOUT_MIN || timeout > MCP_TIMEOUT_MAX) {
    errors.timeout = `调用超时必须是 ${MCP_TIMEOUT_MIN}–${MCP_TIMEOUT_MAX} 秒`;
  } else payload.timeout = timeout;
  const transportChanged =
    editing && (form.transportTouched || form.transport !== initial?.transport);
  if (form.transport === 'stdio') {
    buildStdioPayload(form, editing, transportChanged, errors, payload);
    const env = buildPairPayload(form.envRows, form.envKeys, form.envRemoved, '环境变量', false);
    if (env.error) errors.env = env.error;
    else if (!editing || hasPairRows(form.envRows)) payload.env = env.pairs;
  } else {
    buildRemotePayload(form, editing, transportChanged, errors, payload);
  }
  const slugChanged = editing ? slug !== initial?.slug : Boolean(slug);
  return { payload, errors, slugChanged };
}

export interface CheckResult {
  status?: string;
  httpStatus?: number;
  toolCount?: number;
  error?: string;
  errorCode?: string;
  durationMs?: number;
  checkedAt?: string;
}

export function checkResultToast(result: CheckResult | undefined): {
  kind: 'success' | 'warn' | 'error';
  title: string;
  description: string;
} {
  const status = result?.status ?? '';
  const tools = `${result?.toolCount ?? 0} 个工具`;
  if (status === 'on') {
    return {
      kind: 'success',
      title: '检查通过',
      description: `${tools} · HTTP ${result?.httpStatus ?? 200}`,
    };
  }
  if (status === 'warn') {
    return {
      kind: 'warn',
      title: '检查完成，有警告',
      description: result?.error || '工具列表不完整或存在名称冲突',
    };
  }
  return {
    kind: 'error',
    title: '检查失败',
    description: result?.error || '上游不可达或返回异常',
  };
}

export function serverStatus(server: McpServer): {
  label: string;
  tone: 'ok' | 'warn' | 'error' | 'idle';
} {
  if (!server.enabled) return { label: '停用', tone: 'idle' };
  if (!server.directEnabled) return { label: '直连未开启', tone: 'warn' };
  return { label: '可用', tone: 'ok' };
}

export function healthLamp(status: string | null | undefined): LampStatus {
  if (status === 'on' || status === 'ok') return 'ok';
  if (status === 'warn') return 'warn';
  if (status === 'bad' || status === 'error') return 'error';
  if (status === 'off') return 'idle';
  return 'idle';
}

export function lastCheckLabel(server: McpServer): string {
  const value = server.health?.lastCheckAt || server.lastCheckAt || '';
  return value ? formatRelative(value) : '未检查';
}

export interface McpServerParts {
  builtin: McpServer | undefined;
  external: McpServer[];
  /** 内置（存在时 1）+ 外部；与 MCP 视图可见卡片总数一致。 */
  total: number;
}

/** 列表 `data` 只含外部项；内置项单列在 `meta.builtin`，总数含内置。 */
export function mcpServerParts(data: McpServerListResponse | undefined): McpServerParts {
  const builtin = data?.meta.builtin as McpServer | undefined;
  const external = (data?.data ?? []).filter((item) => item.id !== 0) as McpServer[];
  const externalTotal = data?.pagination.total ?? external.length;
  return { builtin, external, total: (builtin ? 1 : 0) + externalTotal };
}

export function filterServers(servers: McpServer[], query: string): McpServer[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return servers;
  return servers.filter(
    (server) =>
      server.name.toLowerCase().includes(needle) || server.slug.toLowerCase().includes(needle),
  );
}

export function errorSummary(server: McpServer, expanded: boolean): string {
  const error = String(server.health?.lastError || server.lastError || '').trim();
  if (!error) return '';
  return expanded ? error : error.slice(0, 200);
}
