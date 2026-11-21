/*
 * MCP 资源/聚合成员输入归一化主体（S4-18 自 src/mcp.js 的
 * normalizeMcpServerInput 原样移出，按原顺序分段满足新函数 ≤60 行）。
 *
 * 分段顺序与 base 完全一致（无重排）：跨层字段抛错 → name → transport →
 * cfg/oldConfig/allowPrivate → stdio（command → args → cwd → unsafe 直抛 →
 * 清 url/host）或非 stdio（URL 校验 → 清 command/args/cwd）→ env → headers →
 * timeout → enabled/directEnabled → 按原键序构造返回。
 *
 * 接线（prep 方案 A）：decodeMcpConfig 与 MCP_* 公共常量由根门面以冻结 deps
 * 注入（根单主，本目录不复制常量、不反向 import src/mcp.js）；私有校验
 * helper/常量来自同目录 validation.js 与 pairs.js。
 */
import { HttpError } from '../../../errors.js';

import { normalizePairs } from './pairs.js';
import {
  ENV_KEY_RE,
  HEADER_KEY_RE,
  checkStdioCommand,
  isControlFree,
  validateStdioCwd,
  validateUpstreamUrl,
} from './validation.js';

// 资源层与成员层各自拒绝对方的关联字段，避免静默忽略跨层配置。
// 资源层的 directEnabled/direct_enabled 是合法字段，不在拒绝列表内。
function assertNoCrossLayerFields(source, kind) {
  const crossLayerFields =
    kind === 'member'
      ? [
          'resourceId',
          'resource_id',
          'aggregationId',
          'aggregation_id',
          'directEnabled',
          'direct_enabled',
        ]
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
        },
      );
    }
  }
}

function readName(deps, source, existing, errors, errorDetails) {
  const { MCP_NAME_MAX } = deps;
  const name = String(source.name ?? existing?.row?.name ?? '').trim();
  if (!name) {
    errors.push('名称不能为空');
    errorDetails.push({ field: 'name', message: '名称不能为空' });
  } else if (name.length > MCP_NAME_MAX) {
    errors.push(`名称不能超过 ${MCP_NAME_MAX} 个字符`);
    errorDetails.push({ field: 'name', message: `名称不能超过 ${MCP_NAME_MAX} 个字符` });
  }
  return name;
}

function readTransport(deps, source, existing, errors, errorDetails) {
  const { MCP_TRANSPORTS } = deps;
  const transport = String(source.transport ?? existing?.row?.transport ?? 'stdio').trim();
  if (!MCP_TRANSPORTS.includes(transport)) {
    errors.push('transport 只支持 stdio / http / sse / ws');
    errorDetails.push({ field: 'transport', message: '不支持的 transport' });
  }
  return transport;
}

// args 非 array/超数量时沿用 oldConfig.args（base 行为：args 保持初值不清空）。
function normalizeStdioArgs(deps, cfg, oldConfig, errors, errorDetails) {
  const { MCP_ARGS_MAX, MCP_ARGS_TOTAL_MAX, MCP_ARG_MAX } = deps;
  if (cfg.args === undefined) return oldConfig.args;
  if (!Array.isArray(cfg.args)) {
    errors.push('参数必须是数组');
    errorDetails.push({ field: 'args', message: '参数必须是数组' });
    return oldConfig.args;
  }
  if (cfg.args.length > MCP_ARGS_MAX) {
    errors.push(`参数最多 ${MCP_ARGS_MAX} 个`);
    errorDetails.push({ field: 'args', message: '参数过多' });
    return oldConfig.args;
  }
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
  return cfg.args.filter((item) => typeof item === 'string');
}

function normalizeStdioConfig(deps, { cfg, oldConfig, errors, errorDetails }) {
  const { MCP_COMMAND_MAX } = deps;
  let command = cfg.command !== undefined ? String(cfg.command ?? '') : oldConfig.command;
  if (!String(command || '').trim()) {
    errors.push('stdio 服务器必须填写命令');
    errorDetails.push({ field: 'command', message: '命令不能为空' });
  } else if (String(command).length > MCP_COMMAND_MAX) {
    errors.push(`命令不能超过 ${MCP_COMMAND_MAX} 个字符`);
    errorDetails.push({ field: 'command', message: '命令过长' });
  }
  const args = normalizeStdioArgs(deps, cfg, oldConfig, errors, errorDetails);
  let cwd = oldConfig.cwd;
  if (cfg.cwd !== undefined) cwd = String(cfg.cwd ?? '');
  const cwdResult = validateStdioCwd(deps, cwd);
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
  return { command, args, url: '', host: '', cwd };
}

function normalizeUpstreamConfig(
  deps,
  { transport, cfg, oldConfig, allowPrivate, errors, errorDetails },
) {
  let url = oldConfig.url;
  if (cfg.url !== undefined) url = String(cfg.url ?? '').trim();
  const urlResult = validateUpstreamUrl(deps, transport, url, allowPrivate);
  errors.push(...urlResult.errors);
  errorDetails.push(...urlResult.errorDetails);
  return {
    command: '',
    args: [],
    url: urlResult.url,
    host: urlResult.host,
    cwd: '',
  };
}

function normalizePairFields(deps, cfg, oldConfig, errors, errorDetails) {
  const { MCP_ENV_MAX, MCP_HEADER_MAX } = deps;
  const env = normalizePairs(deps, cfg.env, {
    label: '环境变量',
    max: MCP_ENV_MAX,
    keyRe: ENV_KEY_RE,
    existing: oldConfig.env,
  });
  errors.push(...env.errors);
  errorDetails.push(...env.errorDetails);
  const headers = normalizePairs(deps, cfg.headers, {
    label: '请求头',
    max: MCP_HEADER_MAX,
    keyRe: HEADER_KEY_RE,
    existing: oldConfig.headers,
    caseInsensitive: true,
  });
  errors.push(...headers.errors);
  errorDetails.push(...headers.errorDetails);
  return { env, headers };
}

function readTimeout(deps, cfg, oldConfig, errors, errorDetails) {
  const { MCP_TIMEOUT_DEFAULT, MCP_TIMEOUT_MIN, MCP_TIMEOUT_MAX } = deps;
  let timeout = cfg.timeout !== undefined ? Number(cfg.timeout) : oldConfig.timeout;
  if (!Number.isInteger(timeout) || timeout < MCP_TIMEOUT_MIN || timeout > MCP_TIMEOUT_MAX) {
    errors.push(`调用超时必须是 ${MCP_TIMEOUT_MIN}–${MCP_TIMEOUT_MAX} 秒`);
    errorDetails.push({ field: 'timeout', message: '超时范围不正确' });
    timeout = MCP_TIMEOUT_DEFAULT;
  }
  return timeout;
}

function readServerFlags(source, existing, kind) {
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
  return { enabled, directEnabled };
}

function buildNormalizeResult({
  errors,
  errorDetails,
  name,
  transport,
  config,
  env,
  headers,
  allowPrivate,
  timeout,
  enabled,
  directEnabled,
}) {
  return {
    errors,
    errorDetails,
    value: {
      name,
      transport,
      host: config.host,
      enabled,
      directEnabled,
      config: {
        command: config.command,
        args: config.args,
        url: config.url,
        env: env.value,
        headers: headers.value,
        allowPrivate: transport === 'stdio' ? false : allowPrivate,
        cwd: transport === 'stdio' ? config.cwd : '',
        timeout,
      },
    },
  };
}

/**
 * 归一化资源输入（也用于聚合内成员）。
 * existing 为 { row, config }；成员模式通过 options.kind='member'。
 */
export function normalizeMcpServerInput(deps, input, existing, options) {
  const { decodeMcpConfig } = deps;
  const errors = [];
  const errorDetails = [];
  const source = input && typeof input === 'object' ? input : {};
  const kind = options.kind === 'member' ? 'member' : 'resource';
  assertNoCrossLayerFields(source, kind);

  const name = readName(deps, source, existing, errors, errorDetails);
  const transport = readTransport(deps, source, existing, errors, errorDetails);

  const cfg =
    source.config && typeof source.config === 'object' && !Array.isArray(source.config)
      ? { ...source.config }
      : source;
  const oldConfig = existing?.config || decodeMcpConfig('');
  const allowPrivate =
    cfg.allowPrivate === undefined ? Boolean(oldConfig.allowPrivate) : Boolean(cfg.allowPrivate);

  let config;
  if (transport === 'stdio') {
    config = normalizeStdioConfig(deps, { cfg, oldConfig, errors, errorDetails });
  } else {
    config = normalizeUpstreamConfig(deps, {
      transport,
      cfg,
      oldConfig,
      allowPrivate,
      errors,
      errorDetails,
    });
  }

  const { env, headers } = normalizePairFields(deps, cfg, oldConfig, errors, errorDetails);
  const timeout = readTimeout(deps, cfg, oldConfig, errors, errorDetails);
  const { enabled, directEnabled } = readServerFlags(source, existing, kind);

  return buildNormalizeResult({
    errors,
    errorDetails,
    name,
    transport,
    config,
    env,
    headers,
    allowPrivate,
    timeout,
    enabled,
    directEnabled,
  });
}
