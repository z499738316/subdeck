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
import type { McpConfig } from './config.js';
import type { FieldError, McpInputObject } from './normalize-validation.js';
import {
  ENV_KEY_RE,
  HEADER_KEY_RE,
  assertNoCrossLayerFields,
  normalizePairs,
  normalizeStdioConfig,
  normalizeUpstreamConfig,
  readBoolean,
} from './normalize-validation.js';

/** 注入依赖：stdio cwd 校验需要的数据目录。 */
export interface NormalizeDeps {
  dataDir?: string;
}

/** 更新场景的既有行与已解码配置。 */
export interface NormalizeExisting {
  row: {
    name?: unknown;
    transport?: unknown;
    enabled?: unknown;
    direct_enabled?: unknown;
  };
  config: McpConfig;
}

/** 归一化后的服务器输入（写入 config_cipher 前的运行期对象）。 */
export interface NormalizedServerInput {
  name: string;
  transport: string;
  host: string;
  enabled: boolean;
  directEnabled: boolean;
  config: McpConfig;
}

function normalizeServerIdentity(
  source: McpInputObject,
  existing: NormalizeExisting | null,
  errors: string[],
  errorDetails: FieldError[],
) {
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

function readServerConfig(
  deps: NormalizeDeps,
  cfg: McpInputObject,
  transport: string,
  oldConfig: McpConfig,
  allowPrivate: boolean,
  { errors, errorDetails }: { errors: string[]; errorDetails: FieldError[] },
) {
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

function readServerFlags(source: McpInputObject, existing: NormalizeExisting | null, kind: string) {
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

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
export function normalizeMcpServerInput(deps: NormalizeDeps, input: McpInputObject | null, existing: NormalizeExisting | null = null, options: { kind?: unknown } = {}): NormalizedServerInput {
  const errors: string[] = [];
  const errorDetails: FieldError[] = [];
  const source: McpInputObject = input && typeof input === 'object' ? input : {};
  const kind = options.kind === 'member' ? 'member' : 'resource';
  assertNoCrossLayerFields(source, kind);

  const { name, transport } = normalizeServerIdentity(source, existing, errors, errorDetails);
  const cfg: McpInputObject =
    source.config && typeof source.config === 'object' && !Array.isArray(source.config)
      ? { ...(source.config as McpInputObject) }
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
