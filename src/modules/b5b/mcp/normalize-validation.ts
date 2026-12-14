/*
 * B5b MCP 输入校验基础（注入 dataDir/isPrivateIp/常量）：
 * stdio/上游 URL/键值对/参数/超时的逐项校验与错误文案沿用 2.x。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { HttpError } from '../../../infra/errors.js';
import { isPrivateIp } from '../../tvbox/core/index.js';
import {
  MCP_ARG_MAX,
  MCP_ARGS_MAX,
  MCP_ARGS_TOTAL_MAX,
  MCP_COMMAND_MAX,
  MCP_URL_MAX,
  MCP_VALUE_MAX,
} from './constants.js';

/** 请求/被动输入的宽松对象（字段由既有 typeof/Array.isArray/正则守卫收窄）。 */
export type McpInputObject = { [key: string]: unknown };

/** env/header 键值对（只含字符串键与值）。 */
export interface McpKeyValue {
  key: string;
  value: string;
}

/** 字段级校验错误（进入 HttpError.fieldErrors）。 */
export interface FieldError {
  field: string;
  message: string;
}

/** normalizePairs 结果（value 为过滤后的键值对，errors 由调用方汇总）。 */
export interface PairsResult {
  value: McpKeyValue[];
  errors: string[];
  errorDetails: FieldError[];
}

export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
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

export function isControlFree(value: unknown) {
  return ![...String(value ?? '')].some((ch) => ch < ' ' || ch === '\u007f');
}

export function validationError(message: string, pathName: string, code = 'invalid_config') {
  return new HttpError(400, message, {
    code,
    fieldErrors: [{ path: pathName, message }],
  });
}

export function crossLayerError(kind: string, field: string) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `body.${field}`, message: '不支持的跨层字段' }],
  });
}

export function assertNoCrossLayerFields(source: McpInputObject, kind: string) {
  const fields =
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
  for (const field of fields) {
    if (source[field] !== undefined) throw crossLayerError(kind, field);
  }
}

export function readBoolean(value: unknown, fallback: boolean, field: string) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: `body.${field}`, message: '必须是布尔值' }],
    });
  }
  return value;
}

export function checkStdioCommand(command: unknown, args: string[]) {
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

/** cwd 校验结果（ok=false 时 message 为拒绝原因）。 */
export type StdioCwdResult =
  | { ok: true; value: string; message?: undefined }
  | { ok: false; value?: undefined; message: string };

/** stdio/上游传输归一化后的配置（config.host 供序列化/导出使用）。 */
export interface NormalizedTransportConfig {
  command: string;
  args: string[];
  url: string;
  host: string;
  cwd: string;
}

export function validateStdioCwd(dataDir: string, raw: unknown): StdioCwdResult {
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
    dataReal = fs.realpathSync(dataDir);
  } catch {
    dataReal = path.resolve(dataDir);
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

function validateUpstreamUrl(transport: string, rawUrl: unknown, allowPrivate: boolean) {
  const errors: string[] = [];
  const errorDetails: FieldError[] = [];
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
  if (!isControlFree(url) || /\s/.test(url)) {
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
  const allowed = transport === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'];
  if (!allowed.includes(parsed.protocol)) {
    errors.push(transport === 'ws' ? 'ws 传输只支持 ws/wss' : 'http/sse 传输只支持 http/https');
    errorDetails.push({ field: 'url', message: '不支持的 URL 协议' });
  }
  if (parsed.username || parsed.password) {
    errors.push('URL 不能包含账号密码');
    errorDetails.push({ field: 'url', message: 'URL 不能包含账号密码' });
  }
  const literal = parsed.hostname.startsWith('[') ? parsed.hostname.slice(1, -1) : parsed.hostname;
  if (
    !allowPrivate &&
    (literal.toLowerCase() === 'localhost' || (net.isIP(literal) > 0 && isPrivateIp(literal)))
  ) {
    errors.push('该地址属于私网/回环地址；如确需使用请显式允许私网');
    errorDetails.push({ field: 'url', message: '私网地址被拒绝' });
  }
  return { errors, errorDetails, url, host: parsed.host || '' };
}

function normalizePairs(
  cfg: unknown,
  label: string,
  {
    max,
    keyRe,
    existing,
    caseInsensitive,
  }: { max: number; keyRe: RegExp; existing?: unknown; caseInsensitive?: unknown },
): PairsResult {
  const errors: string[] = [];
  const errorDetails: FieldError[] = [];
  const source = cfg === undefined ? existing : cfg;
  if (source === undefined) return { value: [], errors, errorDetails };
  if (!Array.isArray(source)) {
    errors.push(`${label}必须是数组`);
    errorDetails.push({ field: label === '环境变量' ? 'env' : 'headers', message: '必须是数组' });
    return { value: [], errors, errorDetails };
  }
  if (source.length > max) {
    errors.push(`${label}最多 ${max} 项`);
    errorDetails.push({ field: label === '环境变量' ? 'env' : 'headers', message: '数量过多' });
    return { value: [], errors, errorDetails };
  }
  const seen = new Set();
  const value: McpKeyValue[] = [];
  for (const item of source) {
    const key = String(item?.key ?? '');
    const itemValue = String(item?.value ?? '');
    if (!keyRe.test(key)) {
      errors.push(`${label}名称不合法：${key || '(空)'}`);
      errorDetails.push({ field: label === '环境变量' ? 'env' : 'headers', message: '名称不合法' });
      continue;
    }
    const dedupeKey = caseInsensitive ? key.toLowerCase() : key;
    if (seen.has(dedupeKey)) {
      errors.push(`${label}名称重复：${key}`);
      errorDetails.push({ field: label === '环境变量' ? 'env' : 'headers', message: '名称重复' });
      continue;
    }
    if (itemValue.length > MCP_VALUE_MAX || !isControlFree(itemValue)) {
      errors.push(`${label}值不合法：${key}`);
      errorDetails.push({ field: label === '环境变量' ? 'env' : 'headers', message: '值不合法' });
      continue;
    }
    seen.add(dedupeKey);
    value.push({ key, value: itemValue });
  }
  return { value, errors, errorDetails };
}

function normalizeStdioArgs(
  cfg: McpInputObject,
  oldConfig: { args: string[] },
  errors: string[],
  errorDetails: FieldError[],
): string[] {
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
      errorDetails.push({ field: `args[${index}]`, message: '参数必须是字符串' });
      continue;
    }
    if (arg.length > MCP_ARG_MAX) {
      errors.push(`第 ${index + 1} 个参数不能超过 ${MCP_ARG_MAX} 个字符`);
      errorDetails.push({ field: `args[${index}]`, message: '参数过长' });
    }
    if (!isControlFree(arg)) {
      errors.push(`第 ${index + 1} 个参数包含控制字符`);
      errorDetails.push({ field: `args[${index}]`, message: '参数包含控制字符' });
    }
    total += arg.length;
  }
  if (total > MCP_ARGS_TOTAL_MAX) {
    errors.push('参数总长度不能超过 8 KB');
    errorDetails.push({ field: 'args', message: '参数总长度过长' });
  }
  return cfg.args.filter((item) => typeof item === 'string');
}

function normalizeStdioConfig(
  { dataDir }: { dataDir: string },
  cfg: McpInputObject,
  oldConfig: { command: string; args: string[]; cwd: string },
  errors: string[],
  errorDetails: FieldError[],
): NormalizedTransportConfig {
  const command = cfg.command !== undefined ? String(cfg.command ?? '') : oldConfig.command;
  if (!String(command || '').trim()) {
    errors.push('stdio 服务器必须填写命令');
    errorDetails.push({ field: 'command', message: '命令不能为空' });
  } else if (String(command).length > MCP_COMMAND_MAX) {
    errors.push(`命令不能超过 ${MCP_COMMAND_MAX} 个字符`);
    errorDetails.push({ field: 'command', message: '命令过长' });
  }
  const args = normalizeStdioArgs(cfg, oldConfig, errors, errorDetails);
  let cwd = oldConfig.cwd;
  if (cfg.cwd !== undefined) cwd = String(cfg.cwd ?? '');
  const cwdResult = validateStdioCwd(dataDir, cwd);
  if (!cwdResult.ok) {
    errors.push(cwdResult.message);
    errorDetails.push({ field: 'cwd', message: cwdResult.message });
  } else {
    cwd = cwdResult.value;
  }
  const unsafe = checkStdioCommand(command, args);
  if (unsafe) throw validationError(unsafe.message, 'body.command', unsafe.code);
  return { command, args, url: '', host: '', cwd };
}

function normalizeUpstreamConfig(
  transport: string,
  cfg: McpInputObject,
  oldConfig: { url: string },
  allowPrivate: boolean,
  errors: string[],
  errorDetails: FieldError[],
): NormalizedTransportConfig {
  let url = oldConfig.url;
  if (cfg.url !== undefined) url = String(cfg.url ?? '').trim();
  const result = validateUpstreamUrl(transport, url, allowPrivate);
  errors.push(...result.errors);
  errorDetails.push(...result.errorDetails);
  return { command: '', args: [], url: result.url, host: result.host, cwd: '' };
}

export { normalizePairs, normalizeStdioConfig, normalizeUpstreamConfig };
