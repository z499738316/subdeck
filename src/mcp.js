/**
 * MCP 资源层 / 聚合层配置与健康检查。
 *
 * - 资源层：每个外部 MCP 有全局唯一 slug 与 `/mcp/s/<slug>` 直连；
 *   内置 subdeck 为虚拟 id=0，不落 mcp_servers。
 * - 聚合层：聚合内自建 MCP，slug 仅在聚合内唯一，工具名 `<slug>__<tool>`。
 * - 两层完全独立；配置整体 AES-GCM 加密，列表只暴露键名与数量。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { db } from './db.js';
import { HttpError } from './errors.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { DATA_DIR } from './paths.js';
import { assertSafeUrl, isPrivateIp } from './tvbox.js';
import { revokeEndpointTokens } from './mcp-tokens.js';
import { buildPublicUrl } from './public-url.js';
import { fetchUpstreamTools, checkUpstream } from './mcp-upstream.js';

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'];
export const MCP_EXPORT_FORMATS = ['claude', 'ccswitch'];
export const MCP_NAME_MAX = 60;
export const MCP_SLUG_MAX = 40;
export const MCP_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const MCP_RESERVED_SLUGS = ['subdeck'];
export const MCP_COMMAND_MAX = 512;
export const MCP_ARGS_MAX = 50;
export const MCP_ARGS_TOTAL_MAX = 8 * 1024;
export const MCP_ARG_MAX = 2048;
export const MCP_URL_MAX = 2048;
export const MCP_ENV_MAX = 30;
export const MCP_HEADER_MAX = 20;
export const MCP_VALUE_MAX = 4096;
export const MCP_TIMEOUT_DEFAULT = 60;
export const MCP_TIMEOUT_MIN = 1;
export const MCP_TIMEOUT_MAX = 300;
export const MCP_CACHE_TTL_MS = 5 * 60 * 1000;
export const MCP_CACHE_BUDGET_MS = 10_000;

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const SHELL_COMMANDS = new Set([
  'sh',
  'bash',
  'dash',
  'zsh',
  'ksh',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'pwsh',
]);

function nowIso() {
  return new Date().toISOString();
}

function isControlFree(value) {
  return !/[\u0000-\u001f\u007f]/.test(String(value ?? ''));
}

/* ------------------------------- Slug ------------------------------- */

export function mcpSlugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MCP_SLUG_MAX)
    .replace(/-+$/g, '');
}

export function validateMcpSlug(value) {
  const slug = String(value ?? '').trim();
  if (!slug) return { ok: false, reason: 'empty' };
  if (slug.length > MCP_SLUG_MAX) return { ok: false, reason: 'too_long' };
  if (!MCP_SLUG_RE.test(slug)) return { ok: false, reason: 'format' };
  if (MCP_RESERVED_SLUGS.includes(slug)) return { ok: false, reason: 'reserved' };
  return { ok: true, value: slug };
}

function assertMcpSlug(value, { field = 'slug' } = {}) {
  const result = validateMcpSlug(value);
  if (!result.ok) {
    throw new HttpError(400, 'slug 需为 1–40 位小写字母/数字，首尾为字母或数字，可含连字符', {
      code: result.reason === 'reserved' ? 'reserved_slug' : 'invalid_slug',
      field,
    });
  }
  return result.value;
}

function uniqueSlug(base, exists) {
  const root = mcpSlugify(base) || 'mcp';
  let candidate = root.slice(0, MCP_SLUG_MAX).replace(/-+$/g, '') || 'mcp';
  if (MCP_RESERVED_SLUGS.includes(candidate) || exists(candidate)) {
    for (let index = 2; index < 1000; index += 1) {
      const suffix = `-${index}`;
      candidate = `${root.slice(0, MCP_SLUG_MAX - suffix.length).replace(/-+$/g, '')}${suffix}`;
      if (!MCP_RESERVED_SLUGS.includes(candidate) && !exists(candidate)) break;
    }
  }
  return candidate;
}

export function resourceSlugExists(slug, excludeId = null) {
  return Boolean(
    db
      .prepare('SELECT id FROM mcp_servers WHERE slug = ? AND id <> ?')
      .get(slug, excludeId === null ? -1 : excludeId)
  );
}

export function aggregationSlugExists(slug, excludeId = null) {
  return Boolean(
    db
      .prepare('SELECT id FROM mcp_aggregations WHERE slug = ? AND id <> ?')
      .get(slug, excludeId === null ? -1 : excludeId)
  );
}

/* ----------------------------- 配置解析 ----------------------------- */

export function decodeMcpConfig(cipher) {
  const empty = {
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: MCP_TIMEOUT_DEFAULT,
  };
  if (!cipher) return empty;
  let parsed = null;
  try {
    const raw = decryptSecret(cipher);
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  return {
    command: typeof parsed.command === 'string' ? parsed.command : '',
    args: Array.isArray(parsed.args) ? parsed.args.filter((item) => typeof item === 'string') : [],
    url: typeof parsed.url === 'string' ? parsed.url : '',
    env: Array.isArray(parsed.env)
      ? parsed.env.filter(
          (item) => item && typeof item.key === 'string' && typeof item.value === 'string'
        )
      : [],
    headers: Array.isArray(parsed.headers)
      ? parsed.headers.filter(
          (item) => item && typeof item.key === 'string' && typeof item.value === 'string'
        )
      : [],
    allowPrivate: Boolean(parsed.allowPrivate),
    cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
    timeout: Number.isFinite(Number(parsed.timeout)) ? Number(parsed.timeout) : MCP_TIMEOUT_DEFAULT,
  };
}

/** 网关/健康检查使用的上游行（解密后的配置，不返回前端）。 */
export function upstreamRow(row) {
  return { transport: row.transport, config: decodeMcpConfig(row.config_cipher) };
}

function tokenCounts(endpointType, endpointId) {
  const rows = db
    .prepare('SELECT revoked_at, enabled, expires_at FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?')
    .all(endpointType, endpointId);
  const now = Date.now();
  const summary = { total: rows.length, active: 0, expired: 0, revoked: 0 };
  for (const row of rows) {
    if (row.revoked_at || Number(row.enabled) === 0) summary.revoked += 1;
    else if (row.expires_at && new Date(row.expires_at).getTime() <= now) summary.expired += 1;
    else summary.active += 1;
  }
  return summary;
}

function toolCounts(serverKind, serverId) {
  const cache = getToolCache(serverKind, serverId);
  return {
    toolCount: cache?.tools?.length || 0,
    toolCacheAt: cache?.lastSeenAt || '',
  };
}

export function serializeMcpResource(row, publicInfo = {}) {
  const config = decodeMcpConfig(row.config_cipher);
  const pathName = `/mcp/s/${row.slug}`;
  const baseUrl = publicInfo.baseUrl || '';
  const tokens = tokenCounts('resource', row.id);
  const tools = toolCounts('resource', row.id);
  return {
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    builtin: false,
    locked: false,
    transport: row.transport,
    host: row.host || '',
    enabled: Boolean(row.enabled),
    directEnabled: Boolean(row.direct_enabled),
    directPath: pathName,
    path: pathName,
    url: buildPublicUrl(baseUrl, pathName),
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    allowPrivate: Boolean(config.allowPrivate),
    envKeys: config.env.map((item) => item.key),
    headerKeys: config.headers.map((item) => item.key),
    envCount: config.env.length,
    headerCount: config.headers.length,
    hasConfig: Boolean(config.url || config.command),
    timeout: config.timeout,
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    lastError: row.last_error || '',
    health: {
      status: row.last_check_status || 'unknown',
      lastCheckAt: row.last_check_at || '',
      lastError: row.last_error || '',
      toolCount: tools.toolCount,
    },
    toolCount: tools.toolCount,
    toolCacheAt: tools.toolCacheAt,
    tokenCount: tokens.total,
    activeTokenCount: tokens.active,
    expiredTokenCount: tokens.expired,
    revokedTokenCount: tokens.revoked,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listMcpResourceRows() {
  return db.prepare('SELECT * FROM mcp_servers ORDER BY id ASC').all();
}

export function listMcpResources(publicInfo = {}) {
  return listMcpResourceRows().map((row) => serializeMcpResource(row, publicInfo));
}

export function getMcpResourceRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(numeric) || null
    : null;
}

export function getMcpResource(id, publicInfo = {}) {
  const row = getMcpResourceRow(id);
  return row ? serializeMcpResource(row, publicInfo) : null;
}

export function getMcpResourceBySlug(slug) {
  return db.prepare('SELECT * FROM mcp_servers WHERE slug = ?').get(String(slug || '')) || null;
}

/* --------------------------- 输入校验 --------------------------- */

function normalizePairs(raw, { label, max, keyRe, existing = [], caseInsensitive = false }) {
  const errors = [];
  const errorDetails = [];
  let source = [];
  if (raw === undefined) {
    source = existing.map((item) => ({ key: item.key, value: item.value }));
  } else if (Array.isArray(raw)) {
    source = raw;
  } else if (raw && typeof raw === 'object') {
    source = Object.entries(raw).map(([key, value]) => ({ key, value }));
  } else {
    errors.push(`${label}格式不正确`);
    errorDetails.push({ field: label, message: `${label}格式不正确` });
    return { errors, errorDetails, value: [] };
  }
  if (source.length > max) {
    errors.push(`${label}最多支持 ${max} 对`);
    errorDetails.push({ field: label, message: `${label}最多支持 ${max} 对` });
  }
  const existingMap = new Map();
  for (const item of existing) {
    existingMap.set(caseInsensitive ? item.key.toLowerCase() : item.key, item.value);
  }
  const seen = new Set();
  const pairs = [];
  source.forEach((item, index) => {
    const field = `${label}[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${label}第 ${index + 1} 项格式不正确`);
      errorDetails.push({ field, index, message: '格式不正确' });
      return;
    }
    if (item.remove === true) return;
    const key = String(item.key ?? '').trim();
    if (!key) {
      errors.push(`${label}第 ${index + 1} 项的键名不能为空`);
      errorDetails.push({ field: `${field}.key`, index, message: '键名不能为空' });
      return;
    }
    if (!keyRe.test(key)) {
      errors.push(`${label}键名「${key}」格式不合法`);
      errorDetails.push({ field: `${field}.key`, index, message: '键名格式不合法' });
      return;
    }
    const compareKey = caseInsensitive ? key.toLowerCase() : key;
    if (seen.has(compareKey)) {
      errors.push(`${label}键名「${key}」重复`);
      errorDetails.push({ field: `${field}.key`, index, message: '键名重复' });
      return;
    }
    seen.add(compareKey);
    let value;
    if (item.value === undefined || item.value === null || item.value === '') {
      if (existingMap.has(compareKey)) value = existingMap.get(compareKey);
      else {
        errors.push(`${label}键名「${key}」的值不能为空`);
        errorDetails.push({ field: `${field}.value`, index, message: '值不能为空' });
        return;
      }
    } else if (typeof item.value === 'string') {
      value = item.value;
    } else if (typeof item.value === 'number' || typeof item.value === 'boolean') {
      value = String(item.value);
    } else {
      errors.push(`${label}键名「${key}」的值必须是字符串`);
      errorDetails.push({ field: `${field}.value`, index, message: '值必须是字符串' });
      return;
    }
    if (value.length > MCP_VALUE_MAX) {
      errors.push(`${label}键名「${key}」的值不能超过 ${MCP_VALUE_MAX} 个字符`);
      errorDetails.push({
        field: `${field}.value`,
        index,
        message: `值不能超过 ${MCP_VALUE_MAX} 个字符`,
      });
      return;
    }
    pairs.push({ key, value });
  });
  return { errors, errorDetails, value: pairs };
}

function checkStdioCommand(command, args) {
  const base = path.basename(String(command || '').trim()).toLowerCase();
  if (SHELL_COMMANDS.has(base)) {
    return { code: 'unsafe_command', message: '不允许使用 shell 作为 stdio 命令' };
  }
  if (args.some((arg) => /(^|\/)(sh|bash|dash|zsh|ksh|fish|cmd|powershell|pwsh)$/i.test(arg))) {
    return { code: 'unsafe_command', message: '参数中不允许间接启动 shell' };
  }
  if (args.includes('-c') || args.includes('/c')) {
    return { code: 'unsafe_command', message: '不允许通过 -c 参数执行命令' };
  }
  return null;
}

function validateStdioCwd(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return { ok: true, value: '' };
  if (!path.isAbsolute(value)) return { ok: false, message: 'cwd 必须是绝对路径' };
  if (value.includes('\0') || value.split(path.sep).includes('..')) {
    return { ok: false, message: 'cwd 不允许包含 .. 或控制字符' };
  }
  let real;
  try {
    real = fs.realpathSync(value);
  } catch {
    return { ok: false, message: 'cwd 不存在' };
  }
  let dataReal;
  try {
    dataReal = fs.realpathSync(DATA_DIR);
  } catch {
    dataReal = path.resolve(DATA_DIR);
  }
  if (real !== dataReal && !real.startsWith(`${dataReal}${path.sep}`)) {
    return { ok: false, message: 'cwd 必须位于数据目录内' };
  }
  try {
    if (!fs.statSync(real).isDirectory()) return { ok: false, message: 'cwd 不是目录' };
  } catch {
    return { ok: false, message: 'cwd 不存在' };
  }
  return { ok: true, value: real };
}

function validateUpstreamUrl(transport, rawUrl, allowPrivate) {
  const errors = [];
  const errorDetails = [];
  const url = String(rawUrl ?? '').trim();
  if (!url) {
    errors.push('http / sse / ws 服务器必须填写 URL');
    errorDetails.push({ field: 'url', message: 'URL 不能为空' });
    return { errors, errorDetails, url: '', host: '' };
  }
  if (url.length > MCP_URL_MAX) {
    errors.push(`URL 不能超过 ${MCP_URL_MAX} 个字符`);
    errorDetails.push({ field: 'url', message: 'URL 过长' });
    return { errors, errorDetails, url: '', host: '' };
  }
  if (!isControlFree(url) || /[\s]/.test(url)) {
    errors.push('URL 不能包含空白或控制字符');
    errorDetails.push({ field: 'url', message: 'URL 包含非法字符' });
    return { errors, errorDetails, url: '', host: '' };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    errors.push('URL 不是合法的地址');
    errorDetails.push({ field: 'url', message: 'URL 不是合法的地址' });
    return { errors, errorDetails, url: '', host: '' };
  }
  const allowed =
    transport === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'];
  if (!allowed.includes(parsed.protocol)) {
    errors.push(
      transport === 'ws' ? 'ws 传输只支持 ws/wss' : 'http/sse 传输只支持 http/https'
    );
    errorDetails.push({ field: 'url', message: '不支持的 URL 协议' });
  }
  if (parsed.username || parsed.password) {
    errors.push('URL 不能包含账号密码');
    errorDetails.push({ field: 'url', message: 'URL 不能包含账号密码' });
  }
  const isIpLiteral = parsed.hostname.startsWith('[')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  // 只有字面量 IP/localhost 在这里判断；域名留给 assertSafeUrl 在连接时
  // 解析并复核，避免因 DNS 尚未解析就把正常域名误判为私网。
  if (
    !allowPrivate &&
    (isIpLiteral.toLowerCase() === 'localhost' ||
      (net.isIP(isIpLiteral) > 0 && isPrivateIp(isIpLiteral)))
  ) {
    errors.push('该地址属于私网/回环地址；如确需使用请显式允许私网');
    errorDetails.push({ field: 'url', message: '私网地址被拒绝' });
  }
  return { errors, errorDetails, url, host: parsed.host || '' };
}

/**
 * 归一化资源输入（也用于聚合内成员）。
 * existing 为 { row, config }；成员模式通过 options.kind='member'。
 */
export function normalizeMcpServerInput(input, existing = null, options = {}) {
  const errors = [];
  const errorDetails = [];
  const source = input && typeof input === 'object' ? input : {};
  const kind = options.kind === 'member' ? 'member' : 'resource';
  // 资源层与成员层各自拒绝对方的关联字段，避免静默忽略跨层配置。
  // 资源层的 directEnabled/direct_enabled 是合法字段，不在拒绝列表内。
  const crossLayerFields =
    kind === 'member'
      ? ['resourceId', 'resource_id', 'aggregationId', 'aggregation_id', 'directEnabled', 'direct_enabled']
      : [
          'aggregationId',
          'aggregation_id',
          'aggregationServerId',
          'aggregation_server_id',
          'serverId',
          'server_id',
          'memberId',
          'member_id',
        ];
  for (const field of crossLayerFields) {
    if (source[field] !== undefined) {
      throw new HttpError(
        400,
        kind === 'member' ? '聚合内 MCP 不接受跨层字段' : 'MCP 服务器不接受跨层字段',
        {
          code: 'invalid_field',
          field,
        }
      );
    }
  }

  const name = String(source.name ?? existing?.row?.name ?? '').trim();
  if (!name) {
    errors.push('名称不能为空');
    errorDetails.push({ field: 'name', message: '名称不能为空' });
  } else if (name.length > MCP_NAME_MAX) {
    errors.push(`名称不能超过 ${MCP_NAME_MAX} 个字符`);
    errorDetails.push({ field: 'name', message: `名称不能超过 ${MCP_NAME_MAX} 个字符` });
  }

  const transport = String(source.transport ?? existing?.row?.transport ?? 'stdio').trim();
  if (!MCP_TRANSPORTS.includes(transport)) {
    errors.push('transport 只支持 stdio / http / sse / ws');
    errorDetails.push({ field: 'transport', message: '不支持的 transport' });
  }

  const cfg =
    source.config && typeof source.config === 'object' && !Array.isArray(source.config)
      ? { ...source.config }
      : source;
  const oldConfig = existing?.config || decodeMcpConfig('');
  let command = oldConfig.command;
  let args = oldConfig.args;
  let url = oldConfig.url;
  let host = existing?.row?.host || '';
  let cwd = oldConfig.cwd;
  const allowPrivate =
    cfg.allowPrivate === undefined ? Boolean(oldConfig.allowPrivate) : Boolean(cfg.allowPrivate);

  if (transport === 'stdio') {
    command = cfg.command !== undefined ? String(cfg.command ?? '') : command;
    if (!String(command || '').trim()) {
      errors.push('stdio 服务器必须填写命令');
      errorDetails.push({ field: 'command', message: '命令不能为空' });
    } else if (String(command).length > MCP_COMMAND_MAX) {
      errors.push(`命令不能超过 ${MCP_COMMAND_MAX} 个字符`);
      errorDetails.push({ field: 'command', message: '命令过长' });
    }
    if (cfg.args !== undefined) {
      if (!Array.isArray(cfg.args)) {
        errors.push('参数必须是数组');
        errorDetails.push({ field: 'args', message: '参数必须是数组' });
      } else if (cfg.args.length > MCP_ARGS_MAX) {
        errors.push(`参数最多 ${MCP_ARGS_MAX} 个`);
        errorDetails.push({ field: 'args', message: '参数过多' });
      } else {
        let total = 0;
        for (let index = 0; index < cfg.args.length; index += 1) {
          const arg = cfg.args[index];
          if (typeof arg !== 'string') {
            errors.push(`第 ${index + 1} 个参数必须是字符串`);
            errorDetails.push({ field: `args[${index}]`, index, message: '参数必须是字符串' });
            continue;
          }
          if (arg.length > MCP_ARG_MAX) {
            errors.push(`第 ${index + 1} 个参数不能超过 ${MCP_ARG_MAX} 个字符`);
            errorDetails.push({ field: `args[${index}]`, index, message: '参数过长' });
          }
          if (!isControlFree(arg)) {
            errors.push(`第 ${index + 1} 个参数包含控制字符`);
            errorDetails.push({ field: `args[${index}]`, index, message: '参数包含控制字符' });
          }
          total += arg.length;
        }
        if (total > MCP_ARGS_TOTAL_MAX) {
          errors.push('参数总长度不能超过 8 KB');
          errorDetails.push({ field: 'args', message: '参数总长度过长' });
        }
        args = cfg.args.filter((item) => typeof item === 'string');
      }
    } else {
      args = oldConfig.args;
    }
    if (cfg.cwd !== undefined) cwd = String(cfg.cwd ?? '');
    const cwdResult = validateStdioCwd(cwd);
    if (!cwdResult.ok) {
      errors.push(cwdResult.message);
      errorDetails.push({ field: 'cwd', message: cwdResult.message });
    } else {
      cwd = cwdResult.value;
    }
    const unsafe = checkStdioCommand(command, args);
    if (unsafe) {
      throw new HttpError(400, unsafe.message, { code: unsafe.code, field: 'command' });
    }
    url = '';
    host = '';
  } else {
    if (cfg.url !== undefined) url = String(cfg.url ?? '').trim();
    const urlResult = validateUpstreamUrl(transport, url, allowPrivate);
    errors.push(...urlResult.errors);
    errorDetails.push(...urlResult.errorDetails);
    url = urlResult.url;
    host = urlResult.host;
    command = '';
    args = [];
    cwd = '';
  }

  const env = normalizePairs(cfg.env, {
    label: '环境变量',
    max: MCP_ENV_MAX,
    keyRe: ENV_KEY_RE,
    existing: oldConfig.env,
  });
  errors.push(...env.errors);
  errorDetails.push(...env.errorDetails);
  const headers = normalizePairs(cfg.headers, {
    label: '请求头',
    max: MCP_HEADER_MAX,
    keyRe: HEADER_KEY_RE,
    existing: oldConfig.headers,
    caseInsensitive: true,
  });
  errors.push(...headers.errors);
  errorDetails.push(...headers.errorDetails);

  let timeout = cfg.timeout !== undefined ? Number(cfg.timeout) : oldConfig.timeout;
  if (!Number.isInteger(timeout) || timeout < MCP_TIMEOUT_MIN || timeout > MCP_TIMEOUT_MAX) {
    errors.push(`调用超时必须是 ${MCP_TIMEOUT_MIN}–${MCP_TIMEOUT_MAX} 秒`);
    errorDetails.push({ field: 'timeout', message: '超时范围不正确' });
    timeout = MCP_TIMEOUT_DEFAULT;
  }

  const enabled =
    source.enabled === undefined
      ? existing
        ? Boolean(existing.row.enabled)
        : true
      : Boolean(source.enabled);
  const directEnabled =
    kind === 'member'
      ? false
      : source.directEnabled === undefined
        ? existing
          ? Boolean(existing.row.direct_enabled)
          : false
        : Boolean(source.directEnabled);

  return {
    errors,
    errorDetails,
    value: {
      name,
      transport,
      host,
      enabled,
      directEnabled,
      config: {
        command,
        args,
        url,
        env: env.value,
        headers: headers.value,
        allowPrivate: transport === 'stdio' ? false : allowPrivate,
        cwd: transport === 'stdio' ? cwd : '',
        timeout,
      },
    },
  };
}

function failInput(result) {
  if (!result.errors.length) return;
  throw new HttpError(400, result.errors[0], {
    code: 'invalid_config',
    errors: result.errors,
    errorDetails: result.errorDetails,
    field: result.errorDetails[0]?.field,
  });
}

/* ----------------------------- 资源 CRUD ----------------------------- */

function existingResource(id) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return { row, config: decodeMcpConfig(row.config_cipher) };
}

export function createMcpServer(input) {
  const result = normalizeMcpServerInput(input);
  failInput(result);
  const value = result.value;
  let slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (resourceSlugExists(slug)) {
      throw new HttpError(409, '该 slug 已被其他 MCP 使用', { code: 'slug_conflict', field: 'slug' });
    }
  } else {
    slug = uniqueSlug(value.name, (candidate) => resourceSlugExists(candidate));
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_servers
        (name, slug, transport, config_cipher, host, enabled, direct_enabled,
         builtin, locked, last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'unknown', NULL, '', ?, ?)`
    )
    .run(
      value.name,
      slug,
      value.transport,
      encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      value.directEnabled ? 1 : 0,
      now,
      now
    );
  return getMcpResource(Number(info.lastInsertRowid));
}

export function updateMcpServer(id, input) {
  const existing = existingResource(id);
  const result = normalizeMcpServerInput(input, existing);
  failInput(result);
  const value = result.value;
  let slug = existing.row.slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (resourceSlugExists(slug, Number(id))) {
      throw new HttpError(409, '该 slug 已被其他 MCP 使用', { code: 'slug_conflict', field: 'slug' });
    }
  }
  const configChanged =
    value.transport !== existing.row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  db.prepare(
    `UPDATE mcp_servers
        SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?,
            enabled = ?, direct_enabled = ?, updated_at = ?
      WHERE id = ?`
  ).run(
    value.name,
    slug,
    value.transport,
    encryptSecret(JSON.stringify(value.config)),
    value.host,
    value.enabled ? 1 : 0,
    value.directEnabled ? 1 : 0,
    nowIso(),
    Number(id)
  );
  if (configChanged) {
    db.prepare(
      `UPDATE mcp_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = ''
        WHERE id = ?`
    ).run(Number(id));
    deleteToolCache('resource', Number(id));
    db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(id));
  }
  return getMcpResource(id);
}

export function deleteMcpServer(id) {
  const existing = existingResource(id);
  let tokenIds = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    tokenIds = revokeEndpointTokens('resource', Number(id));
    db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(id));
    deleteToolCache('resource', Number(id));
    db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(Number(id));
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  return { resource: serializeMcpResource(existing.row), tokenIds };
}

/* ------------------------------ 聚合 CRUD ------------------------------ */

function assertAggregationConfirm(value) {
  if (value !== true && value !== '1' && value !== 1 && value !== 'true') {
    throw new HttpError(400, '删除聚合需要确认', { code: 'confirmation_required' });
  }
}

export function normalizeAggregationInput(input, existing = null) {
  const source = input && typeof input === 'object' ? input : {};
  // 聚合是独立层：只接受自身字段，资源/成员关联字段必须显式报错而不是被静默忽略。
  const crossLayerFields = [
    'resourceId',
    'resource_id',
    'resourceIds',
    'resource_ids',
    'serverId',
    'server_id',
    'memberId',
    'member_id',
    'memberIds',
    'member_ids',
  ];
  for (const field of crossLayerFields) {
    if (source[field] !== undefined) {
      throw new HttpError(400, '聚合不接受跨层字段', { code: 'invalid_field', field });
    }
  }
  const name = String(source.name ?? existing?.name ?? '').trim();
  if (!name) throw new HttpError(400, '名称不能为空', { code: 'invalid_name', field: 'name' });
  if (name.length > MCP_NAME_MAX) {
    throw new HttpError(400, `名称不能超过 ${MCP_NAME_MAX} 个字符`, {
      code: 'invalid_name',
      field: 'name',
    });
  }
  const description = String(source.description ?? existing?.description ?? '').trim().slice(0, 500);
  const enabled =
    source.enabled === undefined ? (existing ? Boolean(existing.enabled) : true) : Boolean(source.enabled);
  let slug = existing?.slug || '';
  if (source.slug !== undefined && String(source.slug).trim() !== '') {
    slug = assertMcpSlug(source.slug);
    if (aggregationSlugExists(slug, existing ? Number(existing.id) : null)) {
      throw new HttpError(409, '该 slug 已被其他聚合使用', { code: 'slug_conflict', field: 'slug' });
    }
  }
  return { name, slug, description, enabled };
}

export function listAggregationRows() {
  return db.prepare('SELECT * FROM mcp_aggregations ORDER BY id ASC').all();
}

export function getAggregationRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_aggregations WHERE id = ?').get(numeric) || null
    : null;
}

export function getAggregationBySlug(slug) {
  return db.prepare('SELECT * FROM mcp_aggregations WHERE slug = ?').get(String(slug || '')) || null;
}

export function listAggregationServerRows(aggregationId) {
  return db
    .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? ORDER BY id ASC')
    .all(Number(aggregationId));
}

export function getAggregationServerRow(aggregationId, serverId) {
  return (
    db
      .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?')
      .get(Number(aggregationId), Number(serverId)) || null
  );
}

export function getAggregationServerBySlug(aggregationId, slug) {
  return (
    db
      .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ?')
      .get(Number(aggregationId), String(slug || '')) || null
  );
}

function serializeAggregationMember(row) {
  const config = decodeMcpConfig(row.config_cipher);
  const cache = getToolCache('aggregation_server', row.id);
  return {
    id: Number(row.id),
    aggregationId: Number(row.aggregation_id),
    name: row.name,
    slug: row.slug,
    transport: row.transport,
    host: row.host || '',
    enabled: Boolean(row.enabled),
    allowPrivate: Boolean(config.allowPrivate),
    envKeys: config.env.map((item) => item.key),
    headerKeys: config.headers.map((item) => item.key),
    envCount: config.env.length,
    headerCount: config.headers.length,
    timeout: config.timeout,
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    lastError: row.last_error || '',
    health: {
      status: row.last_check_status || 'unknown',
      lastCheckAt: row.last_check_at || '',
      lastError: row.last_error || '',
      toolCount: cache?.tools?.length || 0,
    },
    toolCount: cache?.tools?.length || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function aggregationHealth(members) {
  const enabled = members.filter((item) => item.enabled);
  if (!enabled.length) {
    return { status: 'on', lastCheckAt: '', lastError: '', toolCount: 0 };
  }
  const statuses = enabled.map((item) => item.lastCheckStatus || 'unknown');
  let status = 'warn';
  if (statuses.every((value) => value === 'on')) status = 'on';
  else if (statuses.every((value) => value === 'bad')) status = 'bad';
  else if (statuses.every((value) => value === 'unknown')) status = 'unknown';
  const lastCheckAt = enabled
    .map((item) => item.lastCheckAt)
    .filter(Boolean)
    .sort()
    .pop() || '';
  const lastError = enabled.find((item) => item.lastError)?.lastError || '';
  const toolCount = enabled.reduce((total, item) => total + (item.toolCount || 0), 0);
  return { status, lastCheckAt, lastError, toolCount };
}

export function serializeAggregation(row, publicInfo = {}) {
  const members = listAggregationServerRows(row.id).map(serializeAggregationMember);
  const pathName = `/mcp/g/${row.slug}`;
  const baseUrl = publicInfo.baseUrl || '';
  const tokens = tokenCounts('aggregation', row.id);
  return {
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description || '',
    enabled: Boolean(row.enabled),
    path: pathName,
    directPath: pathName,
    url: buildPublicUrl(baseUrl, pathName),
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    serverCount: members.length,
    enabledServerCount: members.filter((item) => item.enabled).length,
    toolCount: members.reduce((total, item) => total + item.toolCount, 0),
    health: aggregationHealth(members),
    tokenCount: tokens.total,
    activeTokenCount: tokens.active,
    expiredTokenCount: tokens.expired,
    revokedTokenCount: tokens.revoked,
    members,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listMcpAggregations(publicInfo = {}) {
  return listAggregationRows().map((row) => serializeAggregation(row, publicInfo));
}

export function getMcpAggregation(id, publicInfo = {}) {
  const row = getAggregationRow(id);
  return row ? serializeAggregation(row, publicInfo) : null;
}

export function createMcpAggregation(input) {
  const value = normalizeAggregationInput(input);
  let slug = value.slug;
  if (!slug) slug = uniqueSlug(value.name, (candidate) => aggregationSlugExists(candidate));
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_aggregations (name, slug, description, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(value.name, slug, value.description, value.enabled ? 1 : 0, now, now);
  return getMcpAggregation(Number(info.lastInsertRowid));
}

export function updateMcpAggregation(id, input) {
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const value = normalizeAggregationInput(input, row);
  db.prepare(
    'UPDATE mcp_aggregations SET name = ?, slug = ?, description = ?, enabled = ?, updated_at = ? WHERE id = ?'
  ).run(value.name, value.slug, value.description, value.enabled ? 1 : 0, nowIso(), Number(id));
  return getMcpAggregation(id);
}

export function deleteMcpAggregation(id, { confirm } = {}) {
  assertAggregationConfirm(confirm);
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = listAggregationServerRows(id);
  let tokenIds = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    tokenIds = revokeEndpointTokens('aggregation', Number(id));
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ?').run(Number(id));
    for (const member of members) deleteToolCache('aggregation_server', member.id);
    db.prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ?').run(Number(id));
    db.prepare('DELETE FROM mcp_aggregations WHERE id = ?').run(Number(id));
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  return { aggregation: serializeAggregation(row), tokenIds, memberIds: members.map((item) => Number(item.id)) };
}

function memberSlugExists(aggregationId, slug, excludeId = null) {
  return Boolean(
    db
      .prepare(
        'SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ? AND id <> ?'
      )
      .get(Number(aggregationId), slug, excludeId === null ? -1 : excludeId)
  );
}

function assertAggregationExists(id) {
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  return row;
}

export function createAggregationServer(aggregationId, input) {
  const aggregation = assertAggregationExists(aggregationId);
  const result = normalizeMcpServerInput(input, null, { kind: 'member' });
  failInput(result);
  const value = result.value;
  let slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (memberSlugExists(aggregation.id, slug)) {
      throw new HttpError(409, '该 slug 已在本聚合内使用', { code: 'slug_conflict', field: 'slug' });
    }
  } else {
    slug = uniqueSlug(value.name, (candidate) => memberSlugExists(aggregation.id, candidate));
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_aggregation_servers
        (aggregation_id, name, slug, transport, config_cipher, host, enabled,
         last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', NULL, '', ?, ?)`
    )
    .run(
      Number(aggregation.id),
      value.name,
      slug,
      value.transport,
      encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      now,
      now
    );
  return serializeAggregationMember(getAggregationServerRow(aggregation.id, info.lastInsertRowid));
}

export function updateAggregationServer(aggregationId, serverId, input) {
  assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  const existing = { row, config: decodeMcpConfig(row.config_cipher) };
  const result = normalizeMcpServerInput(input, existing, { kind: 'member' });
  failInput(result);
  const value = result.value;
  let slug = row.slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (memberSlugExists(aggregationId, slug, Number(serverId))) {
      throw new HttpError(409, '该 slug 已在本聚合内使用', { code: 'slug_conflict', field: 'slug' });
    }
  }
  const configChanged =
    value.transport !== row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  db.prepare(
    `UPDATE mcp_aggregation_servers
        SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?, enabled = ?, updated_at = ?
      WHERE aggregation_id = ? AND id = ?`
  ).run(
    value.name,
    slug,
    value.transport,
    encryptSecret(JSON.stringify(value.config)),
    value.host,
    value.enabled ? 1 : 0,
    nowIso(),
    Number(aggregationId),
    Number(serverId)
  );
  if (configChanged) {
    db.prepare(
      `UPDATE mcp_aggregation_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = ''
        WHERE aggregation_id = ? AND id = ?`
    ).run(Number(aggregationId), Number(serverId));
    deleteToolCache('aggregation_server', Number(serverId));
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?').run(
      Number(aggregationId),
      Number(serverId)
    );
  }
  return serializeAggregationMember(getAggregationServerRow(aggregationId, serverId));
}

export function deleteAggregationServer(aggregationId, serverId) {
  assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?').run(
      Number(aggregationId),
      Number(serverId)
    );
    deleteToolCache('aggregation_server', Number(serverId));
    db.prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?').run(
      Number(aggregationId),
      Number(serverId)
    );
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  return { server: serializeAggregationMember(row) };
}

/* ------------------------------- 缓存 ------------------------------- */

export function getToolCache(serverKind, serverId) {
  const row = db
    .prepare('SELECT * FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
    .get(serverKind, Number(serverId));
  if (!row) return null;
  let tools = [];
  try {
    const parsed = JSON.parse(row.tools_json || '[]');
    tools = Array.isArray(parsed) ? parsed : [];
  } catch {
    tools = [];
  }
  return {
    serverKind: row.server_kind,
    serverId: Number(row.server_id),
    tools,
    toolCount: Number(row.tool_count) || tools.length,
    lastSeenAt: row.last_seen_at || '',
    lastError: row.last_error || '',
  };
}

export function saveToolCache(serverKind, serverId, { tools, error = '', truncated = false } = {}) {
  const now = nowIso();
  const list = Array.isArray(tools) ? tools : [];
  db.prepare(
    `INSERT INTO mcp_tool_cache (server_kind, server_id, tools_json, tool_count, last_seen_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(server_kind, server_id) DO UPDATE SET
       tools_json = excluded.tools_json,
       tool_count = excluded.tool_count,
       last_seen_at = excluded.last_seen_at,
       last_error = excluded.last_error`
  ).run(
    serverKind,
    Number(serverId),
    JSON.stringify(list),
    list.length,
    now,
    truncated ? 'tool_limit_exceeded' : error
  );
  return getToolCache(serverKind, serverId);
}

export function deleteToolCache(serverKind, serverId) {
  db.prepare('DELETE FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?').run(
    serverKind,
    Number(serverId)
  );
}

export function isToolCacheStale(cache) {
  if (!cache) return true;
  const seen = new Date(cache.lastSeenAt || 0).getTime();
  return !Number.isFinite(seen) || Date.now() - seen > MCP_CACHE_TTL_MS;
}

async function refreshCacheFor(row, { kind, id, budgetMs = MCP_CACHE_BUDGET_MS }) {
  const result = await fetchUpstreamTools(upstreamRow(row), { budgetMs });
  saveToolCache(kind, id, { tools: result.tools, truncated: result.truncated });
  return result;
}

export async function refreshResourceTools(id, options = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return refreshCacheFor(row, { kind: 'resource', id: Number(id), ...options });
}

export async function refreshAggregationServerTools(aggregationId, serverId, options = {}) {
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  return refreshCacheFor(row, {
    kind: 'aggregation_server',
    id: Number(serverId),
    ...options,
  });
}

/**
 * 读取资源工具列表；缓存不存在或过期时同步刷新，总预算 10 秒。
 * 刷新失败时返回旧缓存（可能为空），不抛错。
 */
export async function ensureResourceTools(id, { force = false } = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  let cache = getToolCache('resource', Number(id));
  if (force || !cache) {
    try {
      await refreshResourceTools(id);
      cache = getToolCache('resource', Number(id));
    } catch {
      cache = cache || getToolCache('resource', Number(id));
    }
  } else if (isToolCacheStale(cache)) {
    // 返回旧缓存，后台刷新。
    refreshResourceTools(id).catch(() => null);
  }
  return cache;
}

export async function ensureAggregationServerTools(aggregationId, serverId, { force = false } = {}) {
  let cache = getToolCache('aggregation_server', Number(serverId));
  if (force || !cache) {
    try {
      await refreshAggregationServerTools(aggregationId, serverId);
      cache = getToolCache('aggregation_server', Number(serverId));
    } catch {
      cache = cache || getToolCache('aggregation_server', Number(serverId));
    }
  } else if (isToolCacheStale(cache)) {
    refreshAggregationServerTools(aggregationId, serverId).catch(() => null);
  }
  return cache;
}

/* ---------------------------- 工具开关 ---------------------------- */

export async function getResourceToolsConfig(id, { refresh = false } = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const cache = await ensureResourceTools(id, { force: refresh });
  const prefs = new Map();
  for (const item of db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(Number(id))) {
    prefs.set(item.tool_name, Boolean(item.enabled));
  }
  const tools = (cache?.tools || []).map((tool) => {
    const hasPref = prefs.has(tool.name);
    return {
      name: tool.name,
      originalName: tool.originalName || tool.name,
      title: tool.title || tool.name,
      description: tool.description || '',
      inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      annotations: tool.annotations || {},
      enabled: hasPref ? prefs.get(tool.name) : false,
      defaultEnabled: false,
      available: Boolean(row.enabled),
      unavailableReason: row.enabled ? '' : '资源已停用',
      firstSeen: true,
    };
  });
  return {
    server: serializeMcpResource(row),
    tools,
    toolCount: tools.length,
    enabledCount: tools.filter((tool) => tool.enabled).length,
    cachedAt: cache?.lastSeenAt || '',
    lastError: cache?.lastError || '',
    notice: '外部 MCP 无法识别读写风险，新发现工具默认关闭；请确认用途后开启。',
  };
}

export function saveResourceToolPrefs(id, input = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const cache = getToolCache('resource', Number(id));
  const known = new Map((cache?.tools || []).map((tool) => [tool.name, tool]));
  const changes = collectToolChanges(input, known);
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`
  );
  for (const [name, enabled] of changes) upsert.run(Number(id), name, enabled ? 1 : 0, timestamp);
  return { changed: changes.size, tools: [...changes.keys()], serverId: Number(id) };
}

function collectToolChanges(input, known) {
  const changes = new Map();
  const add = (name, enabled) => {
    const key = String(name || '');
    if (!known.has(key)) {
      throw new HttpError(400, `未知工具：${key}`, { code: 'unknown_tool', tool: key });
    }
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) add(item?.name ?? item?.toolName, item?.enabled);
  } else if (input.prefs && typeof input.prefs === 'object') {
    for (const [name, enabled] of Object.entries(input.prefs)) add(name, enabled);
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [name, enabled] of Object.entries(input.tools)) add(name, enabled);
  }
  if (!changes.size) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  return changes;
}

export async function getAggregationToolsConfig(id, { refresh = false } = {}) {
  const aggregation = getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = listAggregationServerRows(id);
  const prefRows = db
    .prepare('SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?')
    .all(Number(id));
  const prefMap = new Map(prefRows.map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]));
  const out = [];
  for (const member of members) {
    const cache = refresh
      ? await ensureAggregationServerTools(id, member.id, { force: true })
      : getToolCache('aggregation_server', member.id);
    if (refresh && !cache) continue;
    for (const tool of cache?.tools || []) {
      const finalName = `${member.slug}__${tool.name}`;
      const key = `${member.id}:${tool.name}`;
      out.push({
        serverId: Number(member.id),
        serverName: member.name,
        serverSlug: member.slug,
        memberEnabled: Boolean(member.enabled),
        name: finalName,
        finalName,
        originalName: tool.originalName || tool.name,
        toolName: tool.name,
        title: tool.title || tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        annotations: tool.annotations || {},
        enabled: prefMap.has(key) ? prefMap.get(key) : false,
        defaultEnabled: false,
        available: Boolean(member.enabled),
        unavailableReason: member.enabled ? '' : '成员已停用',
      });
    }
  }
  out.sort((left, right) => left.name.localeCompare(right.name));
  return {
    aggregation: serializeAggregation(aggregation),
    tools: out,
    toolCount: out.length,
    enabledCount: out.filter((tool) => tool.enabled).length,
    notice: '成员工具默认关闭；最终工具名固定为 <成员slug>__<工具名>。',
  };
}

export function saveAggregationToolPrefs(id, input = {}) {
  const aggregation = getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = new Map(listAggregationServerRows(id).map((row) => [Number(row.id), row]));
  const known = new Map();
  for (const member of members.values()) {
    const cache = getToolCache('aggregation_server', member.id);
    for (const tool of cache?.tools || []) {
      known.set(`${member.id}:${tool.name}`, tool);
      known.set(`${member.slug}__${tool.name}`, tool);
    }
  }
  const changes = new Map();
  const add = (serverId, toolName, enabled) => {
    const key = `${Number(serverId)}:${String(toolName || '')}`;
    if (!known.has(key)) {
      throw new HttpError(400, `未知工具：${toolName}`, {
        code: 'unknown_tool',
        serverId,
        tool: toolName,
      });
    }
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) {
      if (item?.serverId === undefined) {
        const finalName = String(item?.name || item?.finalName || '');
        const index = finalName.indexOf('__');
        if (index <= 0) {
          throw new HttpError(400, '未知工具', { code: 'unknown_tool', tool: finalName });
        }
        const member = [...members.values()].find((row) => row.slug === finalName.slice(0, index));
        if (!member) {
          throw new HttpError(400, '未知工具', { code: 'unknown_tool', tool: finalName });
        }
        add(member.id, finalName.slice(index + 2), item.enabled);
      } else {
        add(item.serverId, item.toolName ?? item.name, item.enabled);
      }
    }
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [key, enabled] of Object.entries(input.tools)) {
      if (key.includes(':')) {
        const [serverId, toolName] = key.split(/:(.*)/s);
        add(serverId, toolName, enabled);
      } else {
        const index = key.indexOf('__');
        const member = [...members.values()].find((row) => row.slug === key.slice(0, index));
        if (index <= 0 || !member) {
          throw new HttpError(400, `未知工具：${key}`, { code: 'unknown_tool', tool: key });
        }
        add(member.id, key.slice(index + 2), enabled);
      }
    }
  }
  if (!changes.size) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregation_id, server_id, tool_name) DO UPDATE SET enabled = excluded.enabled`
  );
  for (const [key, enabled] of changes) {
    const [serverId, toolName] = key.split(/:(.*)/s);
    upsert.run(Number(id), Number(serverId), toolName, enabled ? 1 : 0);
  }
  return { changed: changes.size, aggregationId: Number(id), updatedAt: timestamp };
}

/* ------------------------------ 健康检查 ------------------------------ */

export async function checkMcpServer(id) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const result = await checkUpstream(upstreamRow(row));
  const now = nowIso();
  db.prepare(
    'UPDATE mcp_servers SET last_check_status = ?, last_check_at = ?, last_error = ? WHERE id = ?'
  ).run(result.status, now, result.error || '', Number(id));
  if (result.tools) {
    saveToolCache('resource', Number(id), {
      tools: result.tools,
      truncated: result.error === 'tool_limit_exceeded',
    });
  }
  return {
    server: getMcpResource(id),
    result: {
      status: result.status,
      httpStatus: 0,
      toolCount: result.toolCount || 0,
      error: result.error || '',
      errorCode: result.errorCode || '',
      durationMs: result.durationMs || 0,
      checkedAt: now,
    },
  };
}

export async function checkAggregationServer(aggregationId, serverId) {
  assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  const result = await checkUpstream(upstreamRow(row));
  const now = nowIso();
  db.prepare(
    `UPDATE mcp_aggregation_servers
        SET last_check_status = ?, last_check_at = ?, last_error = ?
      WHERE aggregation_id = ? AND id = ?`
  ).run(result.status, now, result.error || '', Number(aggregationId), Number(serverId));
  if (result.tools) {
    saveToolCache('aggregation_server', Number(serverId), {
      tools: result.tools,
      truncated: result.error === 'tool_limit_exceeded',
    });
  }
  return {
    member: serializeAggregationMember(getAggregationServerRow(aggregationId, serverId)),
    result: {
      status: result.status,
      toolCount: result.toolCount || 0,
      error: result.error || '',
      errorCode: result.errorCode || '',
      durationMs: result.durationMs || 0,
      checkedAt: now,
    },
  };
}

export async function checkAllAggregationServers(aggregationId) {
  assertAggregationExists(aggregationId);
  const members = listAggregationServerRows(aggregationId);
  const results = [];
  for (const member of members) {
    results.push(await checkAggregationServer(aggregationId, member.id));
  }
  return { aggregation: getMcpAggregation(aggregationId), results };
}

/* -------------------------------- 导出 -------------------------------- */

function gatewayExportEntry({ name, pathName, baseUrl, transport = 'http', description = '' }) {
  const url = buildPublicUrl(baseUrl, pathName);
  return {
    name,
    entry: {
      type: transport,
      url,
      headers: { Authorization: 'Bearer ${SUBDECK_MCP_TOKEN}' },
      ...(description ? { description } : {}),
    },
    variable: {
      name: 'SUBDECK_MCP_TOKEN',
      serverId: 0,
      serverName: name,
      key: 'Authorization',
      kind: 'builtin',
    },
  };
}

function placeholderToken(value) {
  return (
    String(value || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'VALUE'
  );
}

function placeholderName(serverName, serverId, key) {
  const server =
    placeholderToken(serverName) === 'VALUE' ? `SERVER_${serverId}` : placeholderToken(serverName);
  return `SUB_DECK_MCP_${server}_${placeholderToken(key)}`;
}

function buildUpstreamExportEntry(row, { format, plaintext }) {
  const config = decodeMcpConfig(row.config_cipher);
  const variables = [];
  const entry = {};
  if (row.transport === 'stdio') {
    if (format === 'ccswitch') entry.type = 'stdio';
    entry.command = config.command;
    if (config.args.length) entry.args = [...config.args];
    if (config.cwd) entry.cwd = config.cwd;
  } else {
    entry.type = row.transport;
    entry.url = config.url;
  }
  const env = {};
  for (const item of config.env) {
    if (plaintext) env[item.key] = item.value;
    else {
      const name = placeholderName(row.name, row.id, item.key);
      env[item.key] = `\${${name}}`;
      variables.push({
        name,
        serverId: Number(row.id),
        serverName: row.name,
        key: item.key,
        kind: 'env',
      });
    }
  }
  if (Object.keys(env).length) entry.env = env;
  if (row.transport !== 'stdio') {
    const headers = {};
    for (const item of config.headers) {
      if (plaintext) headers[item.key] = item.value;
      else {
        const name = placeholderName(row.name, row.id, item.key);
        headers[item.key] = `\${${name}}`;
        variables.push({
          name,
          serverId: Number(row.id),
          serverName: row.name,
          key: item.key,
          kind: 'header',
        });
      }
    }
    if (Object.keys(headers).length) entry.headers = headers;
  }
  return { entry, variables };
}

/**
 * 导出 MCP 客户端配置。
 * - target=resource&id=0：内置网关端点；
 * - target=resource&id>0：外部资源保持 1.31.0 的上游配置导出；
 * - target=aggregation&id>0：聚合网关端点；
 * - 不传 target：旧行为（内置 + 全部外部资源）。
 */
export function exportMcpConfig({
  target = '',
  id,
  format = 'claude',
  plaintext = false,
  confirm = false,
  publicInfo = {},
} = {}) {
  const exportFormat = String(format || 'claude').toLowerCase();
  if (!MCP_EXPORT_FORMATS.includes(exportFormat)) {
    throw new HttpError(400, '导出格式只支持 claude / ccswitch', {
      code: 'invalid_format',
      field: 'format',
    });
  }
  const includePlaintext = plaintext === true || plaintext === '1' || plaintext === 1;
  if (includePlaintext && confirm !== true && confirm !== '1' && confirm !== 1) {
    throw new HttpError(400, '明文导出需要二次确认', {
      code: 'confirmation_required',
      field: 'confirm',
    });
  }
  const baseUrl = publicInfo.baseUrl || '';
  const warnings = [];
  const mcpServers = {};
  const variables = [];
  let targetName = 'all';
  let targetId = null;

  const addGateway = (name, pathName) => {
    const built = gatewayExportEntry({ name, pathName, baseUrl });
    mcpServers[name] = built.entry;
    variables.push(built.variable);
  };

  if (target === 'aggregation') {
    const aggregation = getAggregationRow(id);
    if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
    targetName = 'aggregation';
    targetId = Number(aggregation.id);
    addGateway(aggregation.name, `/mcp/g/${aggregation.slug}`);
    if (!aggregation.enabled) warnings.push({ code: 'endpoint_disabled', message: '聚合当前已停用' });
    if (!listAggregationServerRows(aggregation.id).length) {
      warnings.push({ code: 'empty_aggregation', message: '聚合内还没有 MCP，tools/list 为空' });
    }
  } else if (target === 'resource') {
    targetName = 'resource';
    targetId = Number(id ?? 0);
    if (Number.isInteger(targetId) && targetId === 0) {
      addGateway('subdeck', '/mcp/s/subdeck');
    } else {
      const row = getMcpResourceRow(targetId);
      if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
      const built = buildUpstreamExportEntry(row, {
        format: exportFormat,
        plaintext: includePlaintext,
      });
      mcpServers[row.name] = built.entry;
      variables.push(...built.variables);
      if (!row.direct_enabled) {
        warnings.push({ code: 'endpoint_disabled', message: '该资源未开启直连' });
      }
    }
  } else if (target) {
    throw new HttpError(400, 'target 只支持 resource / aggregation', {
      code: 'invalid_target',
      field: 'target',
    });
  } else {
    addGateway('subdeck', '/mcp/s/subdeck');
    for (const row of listMcpResourceRows()) {
      const built = buildUpstreamExportEntry(row, {
        format: exportFormat,
        plaintext: includePlaintext,
      });
      mcpServers[row.name] = built.entry;
      variables.push(...built.variables);
    }
  }

  if (!baseUrl) {
    warnings.unshift({
      code: 'public_url_unavailable',
      message: '无法生成绝对地址，已使用相对路径；请配置对外地址或通过域名访问',
    });
  }

  return {
    target: targetName,
    id: targetId,
    format: exportFormat,
    plaintext: includePlaintext,
    baseUrl,
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    serverCount: Object.keys(mcpServers).length,
    variables,
    warnings,
    config: { mcpServers },
    content: { mcpServers },
    notice:
      '内置/聚合端点使用 ${SUBDECK_MCP_TOKEN} 占位；MCP Token 永不导出明文。',
  };
}
