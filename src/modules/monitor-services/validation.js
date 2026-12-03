/*
 * 服务监控字段与目标校验（R-01/R-06）。
 *
 * 保存时做完整 canonical 校验，并把域名解析结果交给同一分类器；
 * 探测时每次解析/每跳重定向复用 revalidateTarget。本模块只依赖 node 内置能力，
 * resolver / now 可注入，生产默认真实实现。
 */
import dns from 'node:dns';
import { domainToASCII } from 'node:url';
import {
  classifyHost,
  classifyIpAddress,
  classifyResolvedAddresses,
  isMetadataHostname,
  normalizeHostname,
  parseIpv4,
  parseIpv6,
} from './target-guard.js';

export const MONITOR_TYPES = ['http', 'tcp', 'ping'];
export const MONITOR_INTERVALS = [60, 120, 300];
export const MONITOR_METHODS = ['GET', 'HEAD'];
export const MAX_TARGET_LENGTH = 2000;
export const MAX_HOST_LENGTH = 255;
const RESOLVE_TIMEOUT_MS = 5000;

// 有意拒绝 C0/DEL 控制字符（名称/分组/目标都不能入库）。
// eslint-disable-next-line no-control-regex -- 安全校验必须匹配控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function codePointLength(value) {
  return [...value].length;
}

/** 名称：trim 后 1–32 字符，拒绝控制字符。 */
export function validateName(raw) {
  if (typeof raw !== 'string') return { error: '名称不能为空' };
  const value = raw.trim();
  if (!value) return { error: '名称不能为空' };
  if (CONTROL_CHARS.test(value)) return { error: '名称不能包含控制字符' };
  if (codePointLength(value) > 32) return { error: '名称长度需为 1–32 个字符' };
  return { value };
}

/** 分组：trim 后 0–20 字符，拒绝控制字符；空串表示未分组。 */
export function validateGroup(raw) {
  if (raw === undefined || raw === null) return { value: '' };
  if (typeof raw !== 'string') return { error: '分组必须是字符串' };
  const value = raw.trim();
  if (CONTROL_CHARS.test(value)) return { error: '分组不能包含控制字符' };
  if (codePointLength(value) > 20) return { error: '分组长度需为 0–20 个字符' };
  return { value };
}

export function validateType(type) {
  if (MONITOR_TYPES.includes(type)) return { value: type };
  return { error: '监控类型必须是 http、tcp 或 ping' };
}

function readInteger(raw, { min, max, fallback, label }) {
  if (raw === undefined) return { value: fallback };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    return { error: `${label}需为 ${min}–${max} 的整数` };
  }
  return { value };
}

/**
 * 间隔/超时/重试/方法/期望状态码校验；partial=true 时只校验出现的字段。
 * 返回 { value, errors }：value 只包含出现的字段（创建时调用方补默认值）。
 */
export function validateMonitorOptions(input = {}, { partial = false } = {}) {
  const value = {};
  const errors = [];
  const take = (result) =>
    result.error ? errors.push(result.error) : (value[result.key] = result.value);
  const fields = [
    ['intervalSeconds', { min: 60, max: 300, fallback: 60, label: '间隔' }],
    ['timeoutSeconds', { min: 1, max: 60, fallback: 10, label: '超时' }],
    ['retries', { min: 0, max: 5, fallback: 2, label: '重试次数' }],
  ];
  for (const [key, opts] of fields) {
    if (partial && input[key] === undefined) continue;
    const result = readInteger(input[key], opts);
    result.key = key;
    if (result.value === undefined && !result.error) result.error = `${opts.label}不能为空`;
    take(result);
  }
  if (value.intervalSeconds !== undefined && !MONITOR_INTERVALS.includes(value.intervalSeconds)) {
    errors.push('间隔必须是 60、120 或 300 秒');
  }
  if (!partial || input.method !== undefined) {
    const method = String(input.method ?? 'GET').toUpperCase();
    if (!MONITOR_METHODS.includes(method)) errors.push('HTTP 方法只支持 GET 或 HEAD');
    else value.method = method;
  }
  if (!partial || input.expectedStatus !== undefined) {
    const expected = readInteger(input.expectedStatus, {
      min: 100,
      max: 599,
      fallback: 200,
      label: '期望状态码',
    });
    if (expected.error) errors.push(expected.error);
    else value.expectedStatus = expected.value;
  }
  return { value, errors };
}

function fail(error) {
  return { ok: false, error };
}

/** HTTP 目标 canonical 解析：只 http/https，≤2000，拒 userinfo/fragment/控制字符。 */
export function parseHttpTarget(raw) {
  if (typeof raw !== 'string') return fail('目标不能为空');
  const text = raw.trim();
  if (!text) return fail('目标不能为空');
  if (text.length > MAX_TARGET_LENGTH) return fail(`目标不能超过 ${MAX_TARGET_LENGTH} 个字符`);
  if (CONTROL_CHARS.test(text)) return fail('目标不能包含控制字符');
  let url;
  try {
    url = new URL(text);
  } catch {
    return fail('目标不是合法的 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('HTTP 目标只支持 http 或 https');
  }
  if (url.username || url.password) return fail('目标不能包含账号密码');
  if (url.hash) return fail('目标不能包含片段（#）');
  if (!url.hostname) return fail('目标缺少主机名');
  return { ok: true, canonical: url.toString(), host: url.hostname, port: url.port, url };
}

function parsePort(text) {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/** TCP 目标：host:port 或 [v6]:port；host ≤255；拒 path/query/userinfo。 */
export function parseTcpTarget(raw) {
  if (typeof raw !== 'string') return fail('目标不能为空');
  const text = raw.trim();
  if (!text) return fail('目标不能为空');
  if (CONTROL_CHARS.test(text) || /\s/.test(text)) return fail('目标不能包含空白或控制字符');
  if (/[/?#@]/.test(text)) return fail('TCP 目标不能包含路径、查询、片段或账号信息');
  const bracket = /^\[([^\]]+)\]:(\d{1,5})$/.exec(text);
  if (bracket) {
    const port = parsePort(bracket[2]);
    if (parseIpv6(bracket[1]) === null) return fail('IPv6 地址不合法');
    if (port === null) return fail('端口需为 1–65535');
    return { ok: true, canonical: `[${bracket[1].toLowerCase()}]:${port}`, host: bracket[1], port };
  }
  if (text.includes('[') || text.includes(']')) return fail('IPv6 目标必须使用 [addr]:port 格式');
  const index = text.lastIndexOf(':');
  if (index <= 0 || text.indexOf(':') !== index)
    return fail('TCP 目标必须为 host:port 或 [IPv6]:port');
  const host = text.slice(0, index);
  const port = parsePort(text.slice(index + 1));
  if (!host || host.length > MAX_HOST_LENGTH) return fail(`主机名长度需为 1–${MAX_HOST_LENGTH}`);
  if (port === null) return fail('端口需为 1–65535');
  return { ok: true, canonical: `${host.toLowerCase()}:${port}`, host, port };
}

function normalizeDomain(host) {
  const ascii = domainToASCII(host).toLowerCase().replace(/\.+$/, '');
  return ascii.length <= MAX_HOST_LENGTH ? ascii : '';
}

/** Ping 目标：host（域名/IPv4/IPv6），≤255，无 port/path/query/%/前导 '-'。 */
export function parsePingTarget(raw) {
  if (typeof raw !== 'string') return fail('目标不能为空');
  let text = raw.trim();
  if (!text) return fail('目标不能为空');
  if (CONTROL_CHARS.test(text) || /\s/.test(text)) return fail('目标不能包含空白或控制字符');
  if (text.startsWith('-')) return fail('目标不能以 - 开头');
  if (/[/?#@%[\]]/.test(text)) return fail('Ping 目标只接受主机名或 IP，不接受端口、路径或查询');
  if (parseIpv4(text) !== null) return { ok: true, canonical: text, host: text };
  if (parseIpv6(text)) return { ok: true, canonical: text.toLowerCase(), host: text.toLowerCase() };
  if (text.includes(':')) return fail('Ping 目标不接受端口');
  const host = normalizeDomain(text);
  if (!host || host.length > MAX_HOST_LENGTH) return fail(`主机名长度需为 1–${MAX_HOST_LENGTH}`);
  return { ok: true, canonical: host, host };
}

export function parseTarget(type, raw) {
  if (type === 'http') return parseHttpTarget(raw);
  if (type === 'tcp') return parseTcpTarget(raw);
  if (type === 'ping') return parsePingTarget(raw);
  return fail('监控类型不合法');
}

/** 目标摘要：HTTP scheme+host+非默认端口；TCP host:port；Ping host。 */
export function formatTargetSummary(type, canonical) {
  if (type === 'http') {
    try {
      const url = new URL(canonical);
      return `${url.protocol}//${url.host}`;
    } catch {
      return '';
    }
  }
  return String(canonical || '');
}

export function familyOf(address) {
  return parseIpv4(address) !== null ? 4 : 6;
}

const DNS_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'EAI_NONAME',
  'EAI_NODATA',
  'EAI_SERVICE',
]);

/** 统一错误分类（探测结果只暴露枚举）。 */
export function classifyError(err) {
  const code = String(err?.code || '');
  const message = String(err?.message || '');
  if (DNS_ERROR_CODES.has(code)) return 'dns';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /timeout/i.test(message)) {
    return 'timeout';
  }
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED') return 'reset';
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(code)) return 'tls';
  if (/certificate|self[- ]signed|\bTLS\b|\bSSL\b/i.test(message)) return 'tls';
  return 'unknown';
}

async function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => {
        const error = new Error('dns timeout');
        error.code = 'ETIMEDOUT';
        reject(error);
      },
      Math.max(1, timeoutMs),
    );
    if (typeof timer.unref === 'function') timer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** 解析域名（all），resolver 可注入：默认 dns.promises.lookup。 */
export async function resolveHostAll(host, { resolver, timeoutMs = RESOLVE_TIMEOUT_MS } = {}) {
  const lookup = resolver || ((name) => dns.promises.lookup(name, { all: true, verbatim: true }));
  try {
    const result = await withTimeout(
      Promise.resolve().then(() => lookup(host)),
      timeoutMs,
    );
    const list = (Array.isArray(result) ? result : [])
      .map((entry) => (typeof entry === 'string' ? { address: entry } : entry))
      .filter((entry) => entry && typeof entry.address === 'string' && entry.address);
    return { ok: true, addresses: list };
  } catch {
    return { ok: false, addresses: [] };
  }
}

function blockedMessage(type) {
  return type === 'ping'
    ? 'Ping 目标地址不允许（内网元数据、回环、链路本地、组播或无效地址）'
    : '目标地址不允许（内网元数据、回环、链路本地、组播或无效地址）';
}

/**
 * 保存时校验：语法 → 元数据/受禁字面 IP → 域名解析结果。
 * DNS 暂时失败允许保存（返回 ok=true, dnsError=true），首次探测记 dns。
 */
export async function validateTargetForSave(type, rawTarget, { resolver } = {}) {
  const parsed = parseTarget(type, rawTarget);
  if (!parsed.ok) return { ok: false, status: 400, message: parsed.error };
  if (isMetadataHostname(parsed.host)) {
    return { ok: false, status: 400, message: blockedMessage(type) };
  }
  const verdict = classifyHost(parsed.host);
  if (!verdict.allowed) return { ok: false, status: 400, message: blockedMessage(type) };
  if (!verdict.needsDns) {
    return { ok: true, canonical: parsed.canonical, addresses: [], dnsError: false };
  }
  const resolved = await resolveHostAll(parsed.host, { resolver });
  if (!resolved.ok || resolved.addresses.length === 0) {
    return { ok: true, canonical: parsed.canonical, addresses: [], dnsError: true };
  }
  const all = classifyResolvedAddresses(resolved.addresses);
  if (!all.allowed) return { ok: false, status: 400, message: blockedMessage(type) };
  return { ok: true, canonical: parsed.canonical, addresses: resolved.addresses, dnsError: false };
}

/**
 * 探测时校验：每次解析/每跳复检；返回已校验地址列表，连接必须使用这些地址。
 * errorType: invalid_target / blocked_target / dns。
 */
export async function revalidateTarget(type, canonicalTarget, { resolver, timeoutMs } = {}) {
  const parsed = parseTarget(type, canonicalTarget);
  if (!parsed.ok) return { ok: false, errorType: 'invalid_target' };
  const verdict = classifyHost(parsed.host);
  if (!verdict.allowed) return { ok: false, errorType: 'blocked_target' };
  const base = { ok: true, host: normalizeHostname(parsed.host), canonical: parsed.canonical };
  if (!verdict.needsDns) {
    const address = normalizeHostname(parsed.host);
    return { ...base, addresses: [{ address, family: familyOf(address) }] };
  }
  const resolved = await resolveHostAll(parsed.host, {
    resolver,
    timeoutMs: timeoutMs === undefined ? RESOLVE_TIMEOUT_MS : timeoutMs,
  });
  if (!resolved.ok || resolved.addresses.length === 0) {
    return { ok: false, errorType: 'dns' };
  }
  const all = classifyResolvedAddresses(resolved.addresses);
  if (!all.allowed) return { ok: false, errorType: 'blocked_target' };
  return { ...base, addresses: resolved.addresses };
}

/** 分类字面地址（供测试与 Ping 参数复用）。 */
export function classifyAddress(address) {
  return classifyIpAddress(address);
}
