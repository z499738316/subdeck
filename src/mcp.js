/**
 * D9：MCP 服务器配置中心。
 *
 * 只保存配置、生成 Claude Code / CC Switch 片段；不启动 stdio 进程、
 * 不执行命令、不代理 MCP 调用。环境变量与请求头的值整体加密保存，
 * 列表 / 日志 / 审计只出现键名与数量。
 */
import { db } from './db.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { HttpError } from './errors.js';
import { assertSafeUrl } from './tvbox.js';

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'];
export const MCP_EXPORT_FORMATS = ['claude', 'ccswitch'];
export const MCP_NAME_MAX = 60;
export const MCP_COMMAND_MAX = 500;
export const MCP_ARGS_MAX = 20;
export const MCP_ARG_MAX = 500;
export const MCP_URL_MAX = 1000;
export const MCP_ENV_MAX = 30;
export const MCP_HEADER_MAX = 20;
export const MCP_VALUE_MAX = 4096;
export const MCP_CHECK_TIMEOUT_MS = 5000;
export const MCP_CHECK_MAX_BYTES = 64 * 1024;
export const MCP_CHECK_MAX_REDIRECTS = 3;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const URL_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

function nowIso() {
  return new Date().toISOString();
}

export function decodeMcpConfig(cipher) {
  const empty = { command: '', args: [], url: '', env: [], headers: [], allowPrivate: false };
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
  };
}

export function serializeMcpServer(row) {
  const config = decodeMcpConfig(row.config_cipher);
  return {
    id: Number(row.id),
    name: row.name,
    transport: row.transport,
    host: row.host || '',
    enabled: Boolean(row.enabled),
    allowPrivate: Boolean(config.allowPrivate),
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    envKeys: config.env.map((item) => item.key),
    headerKeys: config.headers.map((item) => item.key),
    envCount: config.env.length,
    headerCount: config.headers.length,
  };
}

export function listMcpServers() {
  return db
    .prepare('SELECT * FROM mcp_servers ORDER BY id ASC')
    .all()
    .map(serializeMcpServer);
}

export function getMcpServerRow(id) {
  return db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) || null;
}

export function getMcpServer(id) {
  const row = getMcpServerRow(id);
  return row ? serializeMcpServer(row) : null;
}

function assertUniqueName(name, excludeId = null) {
  // 1.31.0：内置 MCP 固定名称 subdeck，外部服务器不得占用。
  if (String(name || '').trim().toLowerCase() === 'subdeck') {
    throw new HttpError(400, '名称 subdeck 为内置 MCP 保留名称', { field: 'name' });
  }
  const row = db
    .prepare('SELECT id FROM mcp_servers WHERE lower(name) = lower(?) AND id <> ?')
    .get(name, excludeId === null ? -1 : excludeId);
  if (row) throw new HttpError(409, '该名称已被其他 MCP 服务器使用', { field: 'name' });
}

function normalizePairs(raw, {
  label,
  max,
  keyRe,
  existing = [],
  caseInsensitive = false,
}) {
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
    const key = String(item.key ?? '').trim();
    if (item.remove === true) return;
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
      if (existingMap.has(compareKey)) {
        value = existingMap.get(compareKey);
      } else {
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

/**
 * 校验 / 归一化 MCP server 输入。existing 传入已解码的配置，用于
 * “已有值留空保持不变”的编辑体验；密钥值不会回传前端。
 */
export function normalizeMcpServerInput(input, existing = null) {
  const errors = [];
  const errorDetails = [];
  const source = input && typeof input === 'object' ? input : {};

  const name = String(source.name ?? existing?.name ?? '').trim();
  if (!name) {
    errors.push('名称不能为空');
    errorDetails.push({ field: 'name', message: '名称不能为空' });
  } else if (name.length > MCP_NAME_MAX) {
    errors.push(`名称不能超过 ${MCP_NAME_MAX} 个字符`);
    errorDetails.push({ field: 'name', message: `名称不能超过 ${MCP_NAME_MAX} 个字符` });
  }

  const transport = String(source.transport ?? existing?.transport ?? 'stdio').trim();
  if (!MCP_TRANSPORTS.includes(transport)) {
    errors.push('transport 只支持 stdio / http / sse / ws');
    errorDetails.push({ field: 'transport', message: '不支持的 transport' });
  }

  const oldConfig = existing?.config || { command: '', args: [], url: '', env: [], headers: [], allowPrivate: false };
  let command = oldConfig.command;
  let args = oldConfig.args;
  let url = oldConfig.url;
  let host = existing?.host || '';

  if (transport === 'stdio') {
    if (source.command !== undefined) {
      command = typeof source.command === 'string' ? source.command : '';
    }
    if (!String(command || '').trim()) {
      errors.push('stdio 服务器必须填写命令');
      errorDetails.push({ field: 'command', message: '命令不能为空' });
    } else if (String(command).length > MCP_COMMAND_MAX) {
      errors.push(`命令不能超过 ${MCP_COMMAND_MAX} 个字符`);
      errorDetails.push({ field: 'command', message: '命令过长' });
    }
    if (source.args !== undefined) {
      if (!Array.isArray(source.args)) {
        errors.push('参数必须是数组');
        errorDetails.push({ field: 'args', message: '参数必须是数组' });
      } else if (source.args.length > MCP_ARGS_MAX) {
        errors.push(`参数最多 ${MCP_ARGS_MAX} 个`);
        errorDetails.push({ field: 'args', message: '参数过多' });
      } else {
        for (let index = 0; index < source.args.length; index += 1) {
          if (typeof source.args[index] !== 'string') {
            errors.push(`第 ${index + 1} 个参数必须是字符串`);
            errorDetails.push({ field: `args[${index}]`, index, message: '参数必须是字符串' });
          } else if (source.args[index].length > MCP_ARG_MAX) {
            errors.push(`第 ${index + 1} 个参数不能超过 ${MCP_ARG_MAX} 个字符`);
            errorDetails.push({ field: `args[${index}]`, index, message: '参数过长' });
          }
        }
        args = source.args.filter((item) => typeof item === 'string');
      }
    }
    url = '';
    host = '';
  } else {
    if (source.url !== undefined) url = typeof source.url === 'string' ? source.url.trim() : '';
    if (!url) {
      errors.push('http / sse / ws 服务器必须填写 URL');
      errorDetails.push({ field: 'url', message: 'URL 不能为空' });
    } else if (url.length > MCP_URL_MAX) {
      errors.push(`URL 不能超过 ${MCP_URL_MAX} 个字符`);
      errorDetails.push({ field: 'url', message: 'URL 过长' });
    } else {
      let parsed = null;
      try {
        parsed = new URL(url);
      } catch {
        errors.push('URL 不是合法的地址');
        errorDetails.push({ field: 'url', message: 'URL 不是合法的地址' });
      }
      if (parsed) {
        if (!URL_PROTOCOLS.has(parsed.protocol)) {
          errors.push('URL 只支持 http/https/ws/wss');
          errorDetails.push({ field: 'url', message: '不支持的 URL 协议' });
        }
        if (parsed.username || parsed.password) {
          errors.push('URL 不能包含账号密码');
          errorDetails.push({ field: 'url', message: 'URL 不能包含账号密码' });
        }
        host = parsed.host || '';
      }
    }
    command = '';
    args = [];
  }

  const env = normalizePairs(source.env, {
    label: '环境变量',
    max: MCP_ENV_MAX,
    keyRe: ENV_KEY_RE,
    existing: oldConfig.env,
  });
  errors.push(...env.errors);
  errorDetails.push(...env.errorDetails);

  const headers = normalizePairs(source.headers, {
    label: '请求头',
    max: MCP_HEADER_MAX,
    keyRe: HEADER_KEY_RE,
    existing: oldConfig.headers,
    caseInsensitive: true,
  });
  errors.push(...headers.errors);
  errorDetails.push(...headers.errorDetails);

  const allowPrivate =
    source.allowPrivate === undefined
      ? Boolean(oldConfig.allowPrivate)
      : Boolean(source.allowPrivate);
  const enabled =
    source.enabled === undefined
      ? (existing ? Boolean(existing.enabled) : true)
      : Boolean(source.enabled);

  return {
    errors,
    errorDetails,
    value: {
      name,
      transport,
      host,
      enabled,
      config: {
        command,
        args,
        url,
        env: env.value,
        headers: headers.value,
        allowPrivate: transport === 'stdio' ? false : allowPrivate,
      },
    },
  };
}

function getExistingForUpdate(id) {
  const row = getMcpServerRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在');
  return {
    ...serializeMcpServer(row),
    config: decodeMcpConfig(row.config_cipher),
  };
}

const SERVER_COLUMNS =
  'id, name, transport, config_cipher, host, enabled, last_check_status, last_check_at, created_at, updated_at';

export function createMcpServer(input) {
  const { errors, errorDetails, value } = normalizeMcpServerInput(input);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, errorDetails, field: errorDetails[0]?.field });
  }
  assertUniqueName(value.name);
  const now = nowIso();
  try {
    const info = db
      .prepare(
        `INSERT INTO mcp_servers
          (name, transport, config_cipher, host, enabled, last_check_status,
           last_check_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?)`
      )
      .run(
        value.name,
        value.transport,
        encryptSecret(JSON.stringify(value.config)),
        value.host,
        value.enabled ? 1 : 0,
        now,
        now
      );
    const row = db
      .prepare(`SELECT ${SERVER_COLUMNS} FROM mcp_servers WHERE id = ?`)
      .get(Number(info.lastInsertRowid));
    return serializeMcpServer(row);
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE')) {
      throw new HttpError(409, '该名称已被其他 MCP 服务器使用', { field: 'name' });
    }
    throw err;
  }
}

export function updateMcpServer(id, input) {
  const existing = getExistingForUpdate(id);
  const { errors, errorDetails, value } = normalizeMcpServerInput(input, existing);
  if (errors.length) {
    throw new HttpError(400, errors[0], { errors, errorDetails, field: errorDetails[0]?.field });
  }
  assertUniqueName(value.name, id);
  try {
    db.prepare(
      `UPDATE mcp_servers
          SET name = ?, transport = ?, config_cipher = ?, host = ?, enabled = ?, updated_at = ?
        WHERE id = ?`
    ).run(
      value.name,
      value.transport,
      encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      nowIso(),
      id
    );
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE')) {
      throw new HttpError(409, '该名称已被其他 MCP 服务器使用', { field: 'name' });
    }
    throw err;
  }
  return getMcpServer(id);
}

export function deleteMcpServer(id) {
  const info = db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  return Number(info.changes) > 0;
}

function placeholderToken(value) {
  const ascii = String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ascii || 'VALUE';
}

function placeholderName(serverName, serverId, key, kind) {
  const server = placeholderToken(serverName) === 'VALUE'
    ? `SERVER_${serverId}`
    : placeholderToken(serverName);
  const suffix = kind === 'header' ? placeholderToken(key) : placeholderToken(key);
  return `SUB_DECK_MCP_${server}_${suffix}`;
}

function buildExportEntry(row, { format, plaintext }) {
  const config = decodeMcpConfig(row.config_cipher);
  const variables = [];
  const entry = {};
  if (row.transport === 'stdio') {
    if (format === 'ccswitch') entry.type = 'stdio';
    entry.command = config.command;
    if (config.args.length) entry.args = [...config.args];
  } else {
    entry.type = row.transport;
    entry.url = config.url;
  }

  const env = {};
  for (const item of config.env) {
    if (plaintext) {
      env[item.key] = item.value;
    } else {
      const name = placeholderName(row.name, row.id, item.key, 'env');
      env[item.key] = `\${${name}}`;
      variables.push({ name, serverId: Number(row.id), serverName: row.name, key: item.key, kind: 'env' });
    }
  }
  if (Object.keys(env).length) entry.env = env;

  if (row.transport !== 'stdio') {
    const headers = {};
    for (const item of config.headers) {
      if (plaintext) {
        headers[item.key] = item.value;
      } else {
        const name = placeholderName(row.name, row.id, item.key, 'header');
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
 * 生成导出片段。plaintext 必须显式 confirm=true；调用方负责 no-store
 * 响应头与“不写日志 / 审计内容”的约束。
 */
export function exportMcpConfig({
  format = 'claude',
  plaintext = false,
  confirm = false,
  builtin = null,
  builtinOnly = false,
} = {}) {
  const exportFormat = String(format || 'claude').toLowerCase();
  if (!MCP_EXPORT_FORMATS.includes(exportFormat)) {
    throw new HttpError(400, '导出格式只支持 claude / ccswitch', { field: 'format' });
  }
  const includePlaintext = plaintext === true || plaintext === '1' || plaintext === 1;
  if (includePlaintext && confirm !== true && confirm !== '1' && confirm !== 1) {
    throw new HttpError(400, '明文导出需要二次确认', { field: 'confirm' });
  }

  const rows = builtinOnly
    ? []
    : db.prepare('SELECT * FROM mcp_servers ORDER BY id ASC').all();
  const mcpServers = {};
  const variables = [];
  const warnings = [];
  let builtinCount = 0;
  // 内置 MCP 置顶；未配置 public_base_url 时省略并给出明确警告。
  if (builtin) {
    if (builtin.urlConfigured && builtin.url) {
      mcpServers.subdeck = {
        type: 'http',
        url: builtin.url,
        headers: { Authorization: 'Bearer ${SUBDECK_MCP_TOKEN}' },
      };
      variables.push({
        name: 'SUBDECK_MCP_TOKEN',
        serverId: 0,
        serverName: 'subdeck',
        key: 'Authorization',
        kind: 'builtin',
      });
      builtinCount = 1;
    } else {
      warnings.push({
        code: 'public_base_url_missing',
        message: '未配置公网地址（public_base_url），已省略内置 MCP 服务器；其他服务器不受影响。',
      });
    }
  }
  for (const row of rows) {
    const { entry, variables: rowVariables } = buildExportEntry(row, {
      format: exportFormat,
      plaintext: includePlaintext,
    });
    mcpServers[row.name] = entry;
    variables.push(...rowVariables);
  }

  return {
    format: exportFormat,
    plaintext: includePlaintext,
    serverCount: rows.length + builtinCount,
    builtinCount,
    builtinIncluded: builtinCount === 1,
    builtinOnly: Boolean(builtinOnly),
    config: { mcpServers },
    variables,
    warnings,
    notice:
      '内置 MCP 的 Token 用 ${SUBDECK_MCP_TOKEN} 占位；导出内容永不包含 MCP Token 明文。',
  };
}

function classifyStatus(statusCode) {
  if (statusCode >= 200 && statusCode < 300) return 'on';
  if (statusCode === 401 || statusCode === 403) return 'on';
  return 'warn';
}

async function probeMcpUrl(url, { allowPrivate }) {
  const deadline = Date.now() + MCP_CHECK_TIMEOUT_MS;
  let current = url;
  for (let redirects = 0; ; redirects += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { status: 'bad', error: 'timeout' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let response;
    try {
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'Sub-Deck-MCPCheck/1.0' },
      });
    } catch {
      clearTimeout(timer);
      return { status: 'bad', error: controller.signal.aborted ? 'timeout' : 'network' };
    }

    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      clearTimeout(timer);
      if (redirects >= MCP_CHECK_MAX_REDIRECTS) {
        return { status: 'bad', error: 'redirect_limit' };
      }
      let next;
      try {
        next = new URL(response.headers.get('location'), current).toString();
        await assertSafeUrl(next, { allowPrivate });
      } catch {
        return { status: 'bad', error: 'redirect_blocked' };
      }
      current = next;
      continue;
    }

    let bytes = 0;
    try {
      if (response.body) {
        const reader = response.body.getReader();
        while (bytes < MCP_CHECK_MAX_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes = Math.min(bytes + (value?.byteLength || 0), MCP_CHECK_MAX_BYTES);
        }
        if (bytes >= MCP_CHECK_MAX_BYTES) {
          try {
            await reader.cancel();
          } catch {
            /* 忽略取消失败 */
          }
        }
      }
    } catch {
      /* 响应体读取失败不影响 HTTP 状态判断 */
    } finally {
      clearTimeout(timer);
    }
    return {
      status: classifyStatus(response.status),
      httpStatus: response.status,
      bytes,
    };
  }
}

/** 健康检查：仅 http/sse/ws；stdio 直接 400，绝不启动子进程。 */
export async function checkMcpServer(id) {
  const row = getMcpServerRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在');
  const config = decodeMcpConfig(row.config_cipher);
  if (row.transport === 'stdio') {
    throw new HttpError(400, 'stdio 服务器不启动进程，无法进行健康检查');
  }
  if (!config.url) throw new HttpError(400, '服务器缺少 URL，无法检查');

  let target = config.url;
  if (target.startsWith('ws://')) target = `http://${target.slice('ws://'.length)}`;
  else if (target.startsWith('wss://')) target = `https://${target.slice('wss://'.length)}`;

  let result;
  try {
    await assertSafeUrl(target, { allowPrivate: config.allowPrivate });
    result = await probeMcpUrl(target, { allowPrivate: config.allowPrivate });
  } catch {
    result = { status: 'bad', error: 'target_blocked' };
  }

  const now = nowIso();
  db.prepare(
    'UPDATE mcp_servers SET last_check_status = ?, last_check_at = ? WHERE id = ?'
  ).run(result.status, now, id);
  return {
    server: getMcpServer(id),
    result: {
      status: result.status,
      httpStatus: result.httpStatus || 0,
      bytes: result.bytes || 0,
      error: result.error || '',
      checkedAt: now,
    },
  };
}
