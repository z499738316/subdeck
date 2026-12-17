/*
 * Ping 探测（R-07）：只用系统 ping 的固定候选路径，execFile argv，不经过 shell；
 * 先解析并分类目标，只把 IP 字面量传给 ping。能力检测（二进制 + 实际执行一次
 * 127.0.0.1）失败时标记 unsupported，不回退 TCP、不判离线、不计入可用率。
 * deps: { resolver, pingRunner, binary/resolveBinary, capability, execFileImpl, now }。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { classifyError, familyOf, parsePingTarget, revalidateTarget } from './validation.js';

export const PING_BINARY_CANDIDATES = [
  '/bin/ping',
  '/usr/bin/ping',
  '/sbin/ping',
  '/usr/sbin/ping',
];
export const CAPABILITY_TTL_MS = 60_000;

export interface PingCapability {
  supported: boolean;
  reason: string;
  checkedAt: number;
  [key: string]: unknown;
}

export interface PingCapabilityView extends PingCapability {
  checked: boolean;
}

export interface PingRunnerInput {
  binary: unknown;
  ip: string;
  family: unknown;
  timeoutMs: number;
  signal?: AbortSignal | null;
}

export interface PingRunnerResult {
  ok?: boolean;
  unsupported?: boolean;
  errorType?: string;
  responseMs?: unknown;
  [key: string]: unknown;
}

export interface ProbeResult {
  ok: boolean;
  unsupported?: boolean;
  responseMs: number | null;
  errorType: string;
  httpStatus?: number;
  certExpiresAt?: string | null;
  redirects?: number;
  [key: string]: unknown;
}

interface ProbePingOptions {
  timeoutMs?: number;
  deps?: Record<string, unknown>;
  signal?: AbortSignal | null;
  [key: string]: unknown;
}

type PingRunner = (input: PingRunnerInput) => Promise<unknown>;

type ProbeOptions = Record<string, unknown>;

interface ExecFileFn {
  (
    file: string,
    args: string[],
    options: Record<string, unknown>,
    callback: (err: unknown, stdout: string, stderr: string) => void,
  ): unknown;
}

let capability: PingCapability | null = null;
let capabilityPending: Promise<PingCapability> | null = null;

export function getPingCapability(): PingCapabilityView {
  if (capability) return { ...capability, checked: true };
  return { supported: false, reason: 'unchecked', checkedAt: 0, checked: false };
}

export function setPingCapabilityForTest(value: unknown): void {
  if (!value) {
    capability = null;
    return;
  }
  // 边界：测试注入的能力视图；字段按既有 Boolean/Number 口径归一。
  const view = value as { supported?: unknown; reason?: unknown; checkedAt?: unknown };
  capability = {
    supported: Boolean(view.supported),
    reason: (view.reason || '') as string,
    checkedAt: Number(view.checkedAt) || Date.now(),
  };
}

export function resetPingCapabilityForTest(): void {
  capability = null;
  capabilityPending = null;
}

function nowMs(deps: Record<string, unknown> | null | undefined): number {
  return typeof deps?.now === 'function' ? (deps.now as () => number)() : Date.now();
}

function failure(errorType: string): ProbeResult {
  return {
    ok: false,
    responseMs: null,
    errorType,
    httpStatus: 0,
    certExpiresAt: null,
    redirects: 0,
  };
}

function unsupported(): ProbeResult {
  return { ok: false, unsupported: true, responseMs: null, errorType: 'unsupported' };
}

function defaultIsUsableBinary(binary: string): boolean {
  try {
    const stat = fs.statSync(binary);
    if (!stat.isFile()) return false;
    fs.accessSync(binary, fs.constants.X_OK);
    // 固定路径还必须 root-owned 且非全局可写，避免本地提权面。
    if (typeof process.getuid === 'function' && process.getuid() === 0 && stat.uid !== 0)
      return false;
    return (stat.mode & 0o002) === 0;
  } catch {
    return false;
  }
}

export function resolvePingBinary(
  isUsable: (binary: string) => boolean = defaultIsUsableBinary,
): string | null {
  for (const candidate of PING_BINARY_CANDIDATES) {
    if (isUsable(candidate)) return candidate;
  }
  return null;
}

function classifyPingFailure(err: unknown, stderr: unknown): string {
  // 边界：execFile 异常/标准错误输出视图；只读取既有 code/killed/signal/message。
  const view = err as
    { message?: unknown; code?: unknown; killed?: unknown; signal?: unknown } | null | undefined;
  const text = `${String(stderr || '')} ${String(view?.message || '')}`;
  if (/operation not permitted|permission denied|not permitted/i.test(text)) return 'unsupported';
  if (view?.code === 'EACCES' || view?.code === 'EPERM') return 'unsupported';
  if (view?.killed || view?.signal === 'SIGKILL' || view?.code === 'ETIMEDOUT') return 'timeout';
  if (/unknown host|name or service not known|temporary failure in name resolution/i.test(text)) {
    return 'dns';
  }
  if (typeof view?.code === 'number' && view.code === 1) return 'timeout';
  return 'unknown';
}

/** 生产 pingRunner：execFile argv，禁 shell；-c 1 -W <ceil(timeout)>，IPv6 加 -6。 */
export function createDefaultPingRunner({
  execFileImpl = execFile,
}: { execFileImpl?: unknown } = {}): PingRunner {
  return function runPing({
    binary,
    ip,
    family,
    timeoutMs,
    signal = null,
  }: PingRunnerInput): Promise<unknown> {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve({ ok: false, errorType: 'aborted' });
        return;
      }
      // 边界：注入 execFile 为兼容签名桩；binary 由调用方解析为已校验路径字符串。
      const exec = execFileImpl as ExecFileFn;
      const waitSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
      const args = ['-c', '1', '-W', String(waitSeconds)];
      if (family === 6) args.unshift('-6');
      args.push(ip);
      const started = Date.now();
      exec(
        binary as string,
        args,
        {
          timeout: timeoutMs + 2000,
          maxBuffer: 64 * 1024,
          encoding: 'utf8',
          killSignal: 'SIGKILL',
          ...(signal ? { signal } : {}),
        },
        (err, stdout, stderr) => {
          if (signal?.aborted) {
            resolve({ ok: false, errorType: 'aborted' });
            return;
          }
          if (err) {
            const errorType = classifyPingFailure(err, stderr);
            resolve(
              errorType === 'unsupported'
                ? { ok: false, unsupported: true }
                : { ok: false, errorType },
            );
            return;
          }
          const match = /time[=<]\s*([\d.]+)\s*ms/i.exec(String(stdout || ''));
          const responseMs = match
            ? Math.round(Number(match[1]))
            : Math.max(0, Date.now() - started);
          resolve({ ok: true, responseMs });
        },
      );
    });
  };
}

/** 能力检测：固定路径可执行 + 实际执行一次 127.0.0.1（本机能力探测，非管理员目标）。 */
export async function detectPingCapability(
  deps: Record<string, unknown> = {},
): Promise<PingCapability> {
  const checkedAt = nowMs(deps);
  const resolveBinary = deps.resolveBinary as (() => unknown) | undefined;
  const isUsable =
    (deps.isUsableBinary as ((binary: string) => boolean) | undefined) || defaultIsUsableBinary;
  const binary =
    deps.binary !== undefined
      ? deps.binary
      : resolveBinary
        ? resolveBinary()
        : resolvePingBinary(isUsable);
  if (!binary) {
    capability = { supported: false, reason: 'missing', checkedAt };
    return capability;
  }
  const runner =
    (deps.pingRunner as PingRunner | undefined) ||
    createDefaultPingRunner({ execFileImpl: deps.execFileImpl });
  let result: unknown;
  try {
    result = await runner({ binary, ip: '127.0.0.1', family: 4, timeoutMs: 3000 });
  } catch {
    result = { ok: false, errorType: 'unknown' };
  }
  const outcome = result as PingRunnerResult | null | undefined;
  if (outcome?.unsupported) capability = { supported: false, reason: 'permission', checkedAt };
  else if (outcome?.ok) capability = { supported: true, reason: '', checkedAt };
  else
    capability = {
      supported: false,
      reason: (outcome?.errorType || 'failed') as string,
      checkedAt,
    };
  return capability;
}

/** 约 60 秒复检；并发调用共享同一次检测。 */
export function ensurePingCapability(deps: Record<string, unknown> = {}): Promise<PingCapability> {
  if (capability && Date.now() - capability.checkedAt < CAPABILITY_TTL_MS) {
    return Promise.resolve(capability);
  }
  if (!capabilityPending) {
    capabilityPending = detectPingCapability(deps).finally(() => {
      capabilityPending = null;
    });
  }
  return capabilityPending;
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal | null): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted)
    return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** 单次 Ping 尝试。能力不可用返回 { unsupported: true }，不产生 up/down。 */
function resolveProbeBinary(deps: Record<string, unknown>): string | null {
  const resolveBinary = deps.resolveBinary as (() => unknown) | undefined;
  const isUsable =
    (deps.isUsableBinary as ((binary: string) => boolean) | undefined) || defaultIsUsableBinary;
  const binary =
    deps.binary !== undefined
      ? deps.binary
      : resolveBinary
        ? resolveBinary()
        : resolvePingBinary(isUsable);
  return binary ? String(binary) : null;
}

function mapPingOutcome(outcome: PingRunnerResult | null | undefined): ProbeResult {
  if (outcome?.unsupported) return unsupported();
  if (outcome?.ok) {
    return {
      ok: true,
      responseMs:
        typeof outcome.responseMs === 'number' && Number.isFinite(outcome.responseMs)
          ? outcome.responseMs
          : null,
      errorType: '',
      httpStatus: 0,
      certExpiresAt: null,
      redirects: 0,
    };
  }
  return failure((outcome?.errorType || 'unknown') as string);
}

/** 单次 Ping 尝试。能力不可用返回 { unsupported: true }，不产生 up/down。 */
export async function probePing(target: unknown, options: ProbeOptions = {}): Promise<ProbeResult> {
  const opts = options as ProbePingOptions;
  const timeoutMs = opts.timeoutMs === undefined ? 10_000 : opts.timeoutMs;
  const deps = opts.deps || {};
  const signal = opts.signal instanceof AbortSignal ? opts.signal : null;
  if (signal?.aborted) return failure('aborted');
  const state = (deps.capability || capability) as PingCapability | null | undefined;
  if (!state?.supported) return unsupported();
  const parsed = parsePingTarget(target);
  if (!parsed.ok) return failure('invalid_target');
  const deadline = nowMs(deps) + timeoutMs;
  const resolved = await revalidateTarget('ping', parsed.canonical, {
    resolver: deps.resolver,
    timeoutMs,
    signal,
  });
  if (signal?.aborted) return failure('aborted');
  if (!resolved.ok) return failure(resolved.errorType);
  const binary = resolveProbeBinary(deps);
  if (!binary) return unsupported();
  const remaining = deadline - nowMs(deps);
  if (remaining <= 0) return failure('timeout');
  const address = resolved.addresses[0];
  const runner =
    (deps.pingRunner as PingRunner | undefined) ||
    createDefaultPingRunner({ execFileImpl: deps.execFileImpl });
  try {
    const result = await withAbort(
      runner({
        binary,
        ip: address.address,
        family: address.family || familyOf(address.address),
        timeoutMs: remaining,
        signal,
      }),
      signal,
    );
    if (signal?.aborted) return failure('aborted');
    return mapPingOutcome(result as PingRunnerResult | null | undefined);
  } catch (err) {
    if (signal?.aborted) return failure('aborted');
    return failure(classifyError(err));
  }
}
