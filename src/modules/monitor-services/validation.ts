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
import type { HostVerdict, IpVerdict } from './target-guard.js';

export const MONITOR_TYPES = ['http', 'tcp', 'ping'];
export const MONITOR_INTERVALS = [60, 120, 300];
export const MONITOR_METHODS = ['GET', 'HEAD'];
export const MAX_TARGET_LENGTH = 2000;
export const MAX_HOST_LENGTH = 255;
const RESOLVE_TIMEOUT_MS = 5000;

// 有意拒绝 C0/DEL 控制字符（名称/分组/目标都不能入库）。
// eslint-disable-next-line no-control-regex -- 安全校验必须匹配控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface ValidationResult<T> {
  value: T;
  error?: string;
}

function validationFailure<T>(error: string): ValidationResult<T> {
  // 边界：错误结果与 base 一样只带 error（读取方先判 error 再读 value）。
  return { error } as ValidationResult<T>;
}

export interface ResolvedAddress {
  address: string;
  family?: unknown;
  [key: string]: unknown;
}

export interface ResolutionResult {
  ok: boolean;
  addresses: ResolvedAddress[];
  aborted?: boolean;
}

interface ReadIntegerOptions {
  min: number;
  max: number;
  fallback: number;
  label: string;
}

interface IntegerSuccess {
  value: number;
  error?: undefined;
}

interface IntegerFailure {
  error: string;
  value?: undefined;
}

type IntegerRead = IntegerSuccess | IntegerFailure;

export interface MonitorOptionsValue {
  intervalSeconds?: number;
  timeoutSeconds?: number;
  retries?: number;
  method?: string;
  expectedStatus?: number;
  [key: string]: string | number | undefined;
}

export interface MonitorOptionsResult {
  value: MonitorOptionsValue;
  errors: string[];
}

export interface TargetParseFailure {
  ok: false;
  error: string;
}

export interface HttpTargetParsed {
  ok: true;
  canonical: string;
  host: string;
  port: string;
  url: URL;
}

export interface HostTargetParsed {
  ok: true;
  canonical: string;
  host: string;
}

export interface TcpTargetParsed {
  ok: true;
  canonical: string;
  host: string;
  port: number;
}

export type TargetParseResult =
  HttpTargetParsed | HostTargetParsed | TcpTargetParsed | TargetParseFailure;

export interface TargetSaveSuccess {
  ok: true;
  canonical: string;
  addresses: ResolvedAddress[];
  dnsError: boolean;
  status?: undefined;
  message?: undefined;
}

export interface TargetSaveFailure {
  ok: false;
  status: number;
  message: string;
  canonical?: undefined;
  addresses?: undefined;
  dnsError?: undefined;
}

export type TargetSaveResult = TargetSaveSuccess | TargetSaveFailure;

export interface RevalidateSuccess {
  ok: true;
  host: string;
  canonical: string;
  addresses: ResolvedAddress[];
  errorType?: undefined;
}

export interface RevalidateFailure {
  ok: false;
  errorType: string;
  host?: undefined;
  canonical?: undefined;
  addresses?: undefined;
}

export type RevalidateResult = RevalidateSuccess | RevalidateFailure;

type Resolver = (host: string) => unknown;

function codePointLength(value: string): number {
  return [...value].length;
}

/** 名称：trim 后 1–32 字符，拒绝控制字符。 */
export function validateName(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') return validationFailure('名称不能为空');
  const value = raw.trim();
  if (!value) return validationFailure('名称不能为空');
  if (CONTROL_CHARS.test(value)) return validationFailure('名称不能包含控制字符');
  if (codePointLength(value) > 32) return validationFailure('名称长度需为 1–32 个字符');
  return { value };
}

/** 分组：trim 后 0–20 字符，拒绝控制字符；空串表示未分组。 */
export function validateGroup(raw: unknown): ValidationResult<string> {
  if (raw === undefined || raw === null) return { value: '' };
  if (typeof raw !== 'string') return validationFailure('分组必须是字符串');
  const value = raw.trim();
  if (CONTROL_CHARS.test(value)) return validationFailure('分组不能包含控制字符');
  if (codePointLength(value) > 20) return validationFailure('分组长度需为 0–20 个字符');
  return { value };
}

export function validateType(type: unknown): ValidationResult<string> {
  if (typeof type === 'string' && MONITOR_TYPES.includes(type)) return { value: type };
  return validationFailure('监控类型必须是 http、tcp 或 ping');
}

function readInteger(raw: unknown, { min, max, fallback, label }: ReadIntegerOptions): IntegerRead {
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
export function validateMonitorOptions(
  input: unknown = {},
  { partial = false }: { partial?: boolean } = {},
): MonitorOptionsResult {
  // 边界：调用方为对象输入（MonitorInput / {}）；与 base 对非对象输入的属性读取一致。
  const source = input as Record<string, unknown>;
  const value: MonitorOptionsValue = {};
  const errors: string[] = [];
  const take = (result: IntegerRead, key: string): void => {
    if (result.error) {
      errors.push(result.error);
      return;
    }
    // readInteger 无错误时必为数字；base 的 undefined 兜底分支不可达。
    value[key] = result.value;
  };
  const fields: ReadonlyArray<readonly [string, ReadIntegerOptions]> = [
    ['intervalSeconds', { min: 60, max: 300, fallback: 60, label: '间隔' }],
    ['timeoutSeconds', { min: 1, max: 60, fallback: 10, label: '超时' }],
    ['retries', { min: 0, max: 5, fallback: 2, label: '重试次数' }],
  ];
  for (const [key, opts] of fields) {
    if (partial && source[key] === undefined) continue;
    take(readInteger(source[key], opts), key);
  }
  if (value.intervalSeconds !== undefined && !MONITOR_INTERVALS.includes(value.intervalSeconds)) {
    errors.push('间隔必须是 60、120 或 300 秒');
  }
  if (!partial || source.method !== undefined) {
    const method = String(source.method ?? 'GET').toUpperCase();
    if (!MONITOR_METHODS.includes(method)) errors.push('HTTP 方法只支持 GET 或 HEAD');
    else value.method = method;
  }
  if (!partial || source.expectedStatus !== undefined) {
    const expected = readInteger(source.expectedStatus, {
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

function fail(error: string): TargetParseFailure {
  return { ok: false, error };
}

/** HTTP 目标 canonical 解析：只 http/https，≤2000，拒 userinfo/fragment/控制字符。 */
export function parseHttpTarget(raw: unknown): HttpTargetParsed | TargetParseFailure {
  if (typeof raw !== 'string') return fail('目标不能为空');
  const text = raw.trim();
  if (!text) return fail('目标不能为空');
  if (text.length > MAX_TARGET_LENGTH) return fail(`目标不能超过 ${MAX_TARGET_LENGTH} 个字符`);
  if (CONTROL_CHARS.test(text)) return fail('目标不能包含控制字符');
  let url: URL;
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

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/** TCP 目标：host:port 或 [v6]:port；host ≤255；拒 path/query/userinfo。 */
export function parseTcpTarget(raw: unknown): TcpTargetParsed | TargetParseFailure {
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

function normalizeDomain(host: string): string {
  const ascii = domainToASCII(host).toLowerCase().replace(/\.+$/, '');
  return ascii.length <= MAX_HOST_LENGTH ? ascii : '';
}

/** Ping 目标：host（域名/IPv4/IPv6），≤255，无 port/path/query/%/前导 '-'。 */
export function parsePingTarget(raw: unknown): HostTargetParsed | TargetParseFailure {
  if (typeof raw !== 'string') return fail('目标不能为空');
  const text = raw.trim();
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

export function parseTarget(type: unknown, raw: unknown): TargetParseResult {
  if (type === 'http') return parseHttpTarget(raw);
  if (type === 'tcp') return parseTcpTarget(raw);
  if (type === 'ping') return parsePingTarget(raw);
  return fail('监控类型不合法');
}

/** 目标摘要：HTTP scheme+host+非默认端口；TCP host:port；Ping host。 */
export function formatTargetSummary(type: unknown, canonical: unknown): string {
  if (type === 'http') {
    try {
      // 边界：canonical 来自 DB/调用方字符串视图；非字符串在 base 同样进入 catch 返回空串。
      const url = new URL(canonical as string);
      return `${url.protocol}//${url.host}`;
    } catch {
      return '';
    }
  }
  return String(canonical || '');
}

export function familyOf(address: unknown): number {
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
export function classifyError(err: unknown): string {
  // 边界：异常对象视图；只读取既有 code/message 并按同一顺序判断。
  const view = err as { code?: unknown; message?: unknown } | null | undefined;
  const code = String(view?.code || '');
  const message = String(view?.message || '');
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

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    const handle = setTimeout(
      () => {
        const error = new Error('dns timeout') as Error & { code?: string };
        error.code = 'ETIMEDOUT';
        reject(error);
      },
      Math.max(1, timeoutMs),
    );
    timer = handle;
    if (typeof handle.unref === 'function') handle.unref();
  });
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<never>((_, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      const error = new Error('aborted') as Error & { code?: string };
      error.code = 'ABORTED';
      reject(error);
      return;
    }
    onAbort = () => {
      const error = new Error('aborted') as Error & { code?: string };
      error.code = 'ABORTED';
      reject(error);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, timeout, aborted]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** 解析域名（all），resolver 可注入：默认 dns.promises.lookup。 */
export async function resolveHostAll(
  host: string,
  {
    resolver,
    timeoutMs = RESOLVE_TIMEOUT_MS,
    signal = null,
  }: { resolver?: unknown; timeoutMs?: number; signal?: AbortSignal | null } = {},
): Promise<ResolutionResult> {
  // 边界：注入 resolver 可为函数；base 直接调用真值 resolver（非函数同样在 catch 内失败）。
  const lookup = (resolver ||
    ((name: string) => dns.promises.lookup(name, { all: true, verbatim: true }))) as Resolver;
  try {
    const result = await withTimeout(
      Promise.resolve().then(() => lookup(host)),
      timeoutMs,
      signal,
    );
    // 边界：DNS 结果为地址项数组；非数组在 base 同样按空列表处理。
    const rawList = Array.isArray(result) ? (result as unknown[]) : [];
    const list: ResolvedAddress[] = [];
    for (const entry of rawList) {
      if (typeof entry === 'string') {
        if (entry) list.push({ address: entry });
        continue;
      }
      // 边界：地址项对象视图；只按既有 address 真值判定，保留 family 等原字段。
      const item = entry as ResolvedAddress | null | undefined;
      if (item && typeof item.address === 'string' && item.address) list.push(item);
    }
    return { ok: true, addresses: list };
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return { ok: false, addresses: [], aborted: Boolean(signal?.aborted || code === 'ABORTED') };
  }
}

function blockedMessage(type: unknown): string {
  return type === 'ping'
    ? 'Ping 目标地址不允许（内网元数据、回环、链路本地、组播或无效地址）'
    : '目标地址不允许（内网元数据、回环、链路本地、组播或无效地址）';
}

/**
 * 保存时校验：语法 → 元数据/受禁字面 IP → 域名解析结果。
 * DNS 暂时失败允许保存（返回 ok=true, dnsError=true），首次探测记 dns。
 */
export async function validateTargetForSave(
  type: unknown,
  rawTarget: unknown,
  { resolver }: { resolver?: unknown } = {},
): Promise<TargetSaveResult> {
  const parsed = parseTarget(type, rawTarget);
  if ('error' in parsed) return { ok: false, status: 400, message: parsed.error };
  if (isMetadataHostname(parsed.host)) {
    return { ok: false, status: 400, message: blockedMessage(type) };
  }
  const verdict: HostVerdict = classifyHost(parsed.host);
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
export async function revalidateTarget(
  type: unknown,
  canonicalTarget: unknown,
  {
    resolver,
    timeoutMs,
    signal = null,
  }: { resolver?: unknown; timeoutMs?: number; signal?: AbortSignal | null } = {},
): Promise<RevalidateResult> {
  if (signal?.aborted) return { ok: false, errorType: 'aborted' };
  const parsed = parseTarget(type, canonicalTarget);
  if (!parsed.ok) return { ok: false, errorType: 'invalid_target' };
  const verdict = classifyHost(parsed.host);
  if (!verdict.allowed) return { ok: false, errorType: 'blocked_target' };
  const base: { ok: true; host: string; canonical: string } = {
    ok: true,
    host: normalizeHostname(parsed.host),
    canonical: parsed.canonical,
  };
  if (!verdict.needsDns) {
    const address = normalizeHostname(parsed.host);
    return { ...base, addresses: [{ address, family: familyOf(address) }] };
  }
  const resolved = await resolveHostAll(parsed.host, {
    resolver,
    timeoutMs: timeoutMs === undefined ? RESOLVE_TIMEOUT_MS : timeoutMs,
    signal,
  });
  if (resolved.aborted || signal?.aborted) return { ok: false, errorType: 'aborted' };
  if (!resolved.ok || resolved.addresses.length === 0) {
    return { ok: false, errorType: 'dns' };
  }
  const all = classifyResolvedAddresses(resolved.addresses);
  if (!all.allowed) return { ok: false, errorType: 'blocked_target' };
  return { ...base, addresses: resolved.addresses };
}

/** 分类字面地址（供测试与 Ping 参数复用）。 */
export function classifyAddress(address: unknown): IpVerdict {
  return classifyIpAddress(address);
}
