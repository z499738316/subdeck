/*
 * B5b MCP 资源/聚合成员输入归一化（注入 dataDir/isPrivateIp/常量）：
 * 校验顺序、阈值与错误文案沿用 2.x；布尔字段严格只接受 JSON boolean
 * （schema 已先行校验，服务层再兜底），不再做 Boolean("false") 转换。
 * 低层校验在 normalize-validation.js，本文件只编排服务器输入。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  MCP_ENV_MAX,
  MCP_HEADER_MAX,
  MCP_NAME_MAX,
  MCP_TIMEOUT_DEFAULT,
  MCP_TIMEOUT_MAX,
  MCP_TIMEOUT_MIN,
  MCP_TRANSPORTS,
} from './constants.js';
import { emptyConfig } from './config.js';
import {
  ENV_KEY_RE,
  HEADER_KEY_RE,
  assertNoCrossLayerFields,
  normalizePairs,
  normalizeStdioConfig,
  normalizeUpstreamConfig,
  readBoolean,
} from './normalize-validation.js';

function normalizeServerIdentity(source, existing, errors, errorDetails) {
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
  return { name, transport };
}

function readServerConfig(deps, cfg, transport, oldConfig, allowPrivate, { errors, errorDetails }) {
  const config =
    transport === 'stdio'
      ? normalizeStdioConfig(deps, cfg, oldConfig, errors, errorDetails)
      : normalizeUpstreamConfig(transport, cfg, oldConfig, allowPrivate, errors, errorDetails);

  const env = normalizePairs(cfg.env, '环境变量', {
    max: MCP_ENV_MAX,
    keyRe: ENV_KEY_RE,
    existing: oldConfig.env,
  });
  const headers = normalizePairs(cfg.headers, '请求头', {
    max: MCP_HEADER_MAX,
    keyRe: HEADER_KEY_RE,
    existing: oldConfig.headers,
    caseInsensitive: true,
  });
  errors.push(...env.errors, ...headers.errors);
  errorDetails.push(...env.errorDetails, ...headers.errorDetails);

  let timeout = cfg.timeout !== undefined ? Number(cfg.timeout) : oldConfig.timeout;
  if (!Number.isInteger(timeout) || timeout < MCP_TIMEOUT_MIN || timeout > MCP_TIMEOUT_MAX) {
    errors.push(`调用超时必须是 ${MCP_TIMEOUT_MIN}–${MCP_TIMEOUT_MAX} 秒`);
    errorDetails.push({ field: 'timeout', message: '超时范围不正确' });
    timeout = MCP_TIMEOUT_DEFAULT;
  }
  return { config, env, headers, timeout };
}

function readServerFlags(source, existing, kind) {
  const enabled = readBoolean(
    source.enabled,
    existing ? Boolean(existing.row.enabled) : true,
    'enabled',
  );
  const directEnabled =
    kind === 'member'
      ? false
      : readBoolean(
          source.directEnabled,
          existing ? Boolean(existing.row.direct_enabled) : false,
          'directEnabled',
        );
  return { enabled, directEnabled };
}

export function normalizeMcpServerInput(deps, input, existing = null, options = {}) {
  const errors = [];
  const errorDetails = [];
  const source = input && typeof input === 'object' ? input : {};
  const kind = options.kind === 'member' ? 'member' : 'resource';
  assertNoCrossLayerFields(source, kind);

  const { name, transport } = normalizeServerIdentity(source, existing, errors, errorDetails);
  const cfg =
    source.config && typeof source.config === 'object' && !Array.isArray(source.config)
      ? { ...source.config }
      : source;
  const oldConfig = existing?.config || emptyConfig();
  const allowPrivate = readBoolean(
    cfg.allowPrivate,
    Boolean(oldConfig.allowPrivate),
    'allowPrivate',
  );
  const { config, env, headers, timeout } = readServerConfig(
    deps,
    cfg,
    transport,
    oldConfig,
    allowPrivate,
    { errors, errorDetails },
  );
  const { enabled, directEnabled } = readServerFlags(source, existing, kind);

  if (errors.length) {
    throw new HttpError(400, errors[0], {
      code: 'invalid_config',
      fieldErrors: errorDetails.map((item) => ({
        path: `body.${item.field}`,
        message: item.message,
      })),
    });
  }

  return {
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
  };
}
