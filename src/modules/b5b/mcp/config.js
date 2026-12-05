/*
 * B5b 公开地址拼接与配置解析（纯函数）。
 * 公开地址由路由层通过 B4 seam 解析后传入 publicInfo；本模块不 import 旧 infra。
 */
import { HttpError } from '../../../infra/errors.js';
import { MCP_TIMEOUT_DEFAULT, MCP_TIMEOUT_MAX, MCP_TIMEOUT_MIN } from './constants.js';

export function buildPublicUrl(baseUrl, pathname) {
  const path = String(pathname || '');
  return baseUrl ? `${baseUrl}${path}` : path;
}

export function emptyConfig() {
  return {
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: MCP_TIMEOUT_DEFAULT,
  };
}

function parseConfig(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizePairs(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item) => item && typeof item.key === 'string' && typeof item.value === 'string',
  );
}

/**
 * 解码 config_cipher。空密文返回空配置；非空但解密/解析失败必须抛 503
 * （fail-closed：不允许用空配置静默外呼或覆盖旧配置）。
 */
export function decodeMcpConfig(crypto, cipher) {
  if (!cipher) return emptyConfig();
  const raw = crypto.decryptSecret(cipher);
  const parsed = raw ? parseConfig(raw) : null;
  if (!parsed) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  const timeout = Number(parsed.timeout);
  return {
    command: typeof parsed.command === 'string' ? parsed.command : '',
    args: Array.isArray(parsed.args) ? parsed.args.filter((item) => typeof item === 'string') : [],
    url: typeof parsed.url === 'string' ? parsed.url : '',
    env: normalizePairs(parsed.env),
    headers: normalizePairs(parsed.headers),
    allowPrivate: parsed.allowPrivate === true,
    cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
    timeout:
      Number.isInteger(timeout) && timeout >= MCP_TIMEOUT_MIN && timeout <= MCP_TIMEOUT_MAX
        ? timeout
        : MCP_TIMEOUT_DEFAULT,
  };
}

/** 网关/外呼用的上游行：只暴露 transport + 解码后的配置。 */
export function upstreamRowOf(crypto, row) {
  return { transport: row.transport, config: decodeMcpConfig(crypto, row.config_cipher) };
}
