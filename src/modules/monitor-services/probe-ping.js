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

let capability = null;
let capabilityPending = null;

export function getPingCapability() {
  if (capability) return { ...capability, checked: true };
  return { supported: false, reason: 'unchecked', checkedAt: 0, checked: false };
}

export function setPingCapabilityForTest(value) {
  capability = value
    ? {
        supported: Boolean(value.supported),
        reason: value.reason || '',
        checkedAt: Number(value.checkedAt) || Date.now(),
      }
    : null;
}

export function resetPingCapabilityForTest() {
  capability = null;
  capabilityPending = null;
}

function nowMs(deps) {
  return typeof deps?.now === 'function' ? deps.now() : Date.now();
}

function failure(errorType) {
  return {
    ok: false,
    responseMs: null,
    errorType,
    httpStatus: 0,
    certExpiresAt: null,
    redirects: 0,
  };
}

function unsupported() {
  return { ok: false, unsupported: true, responseMs: null, errorType: 'unsupported' };
}

function defaultIsUsableBinary(binary) {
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

export function resolvePingBinary(isUsable = defaultIsUsableBinary) {
  for (const candidate of PING_BINARY_CANDIDATES) {
    if (isUsable(candidate)) return candidate;
  }
  return null;
}

function classifyPingFailure(err, stderr) {
  const text = `${String(stderr || '')} ${String(err?.message || '')}`;
  if (/operation not permitted|permission denied|not permitted/i.test(text)) return 'unsupported';
  if (err?.code === 'EACCES' || err?.code === 'EPERM') return 'unsupported';
  if (err?.killed || err?.signal === 'SIGKILL' || err?.code === 'ETIMEDOUT') return 'timeout';
  if (/unknown host|name or service not known|temporary failure in name resolution/i.test(text)) {
    return 'dns';
  }
  if (typeof err?.code === 'number' && err.code === 1) return 'timeout';
  return 'unknown';
}

/** 生产 pingRunner：execFile argv，禁 shell；-c 1 -W <ceil(timeout)>，IPv6 加 -6。 */
export function createDefaultPingRunner({ execFileImpl = execFile } = {}) {
  return function runPing({ binary, ip, family, timeoutMs }) {
    return new Promise((resolve) => {
      const waitSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
      const args = ['-c', '1', '-W', String(waitSeconds)];
      if (family === 6) args.unshift('-6');
      args.push(ip);
      const started = Date.now();
      execFileImpl(
        binary,
        args,
        {
          timeout: timeoutMs + 2000,
          maxBuffer: 64 * 1024,
          encoding: 'utf8',
          killSignal: 'SIGKILL',
        },
        (err, stdout, stderr) => {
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
export async function detectPingCapability(deps = {}) {
  const checkedAt = nowMs(deps);
  const binary =
    deps.binary !== undefined
      ? deps.binary
      : deps.resolveBinary
        ? deps.resolveBinary()
        : resolvePingBinary(deps.isUsableBinary || defaultIsUsableBinary);
  if (!binary) {
    capability = { supported: false, reason: 'missing', checkedAt };
    return capability;
  }
  const runner = deps.pingRunner || createDefaultPingRunner({ execFileImpl: deps.execFileImpl });
  let result;
  try {
    result = await runner({ binary, ip: '127.0.0.1', family: 4, timeoutMs: 3000 });
  } catch {
    result = { ok: false, errorType: 'unknown' };
  }
  if (result?.unsupported) capability = { supported: false, reason: 'permission', checkedAt };
  else if (result?.ok) capability = { supported: true, reason: '', checkedAt };
  else capability = { supported: false, reason: result?.errorType || 'failed', checkedAt };
  return capability;
}

/** 约 60 秒复检；并发调用共享同一次检测。 */
export function ensurePingCapability(deps = {}) {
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

/** 单次 Ping 尝试。能力不可用返回 { unsupported: true }，不产生 up/down。 */
export async function probePing(target, options = {}) {
  const { timeoutMs = 10_000, deps = {} } = options;
  const state = deps.capability || capability;
  if (!state?.supported) return unsupported();
  const parsed = parsePingTarget(target);
  if (!parsed.ok) return failure('invalid_target');
  const deadline = nowMs(deps) + timeoutMs;
  const resolved = await revalidateTarget('ping', parsed.canonical, {
    resolver: deps.resolver,
    timeoutMs,
  });
  if (!resolved.ok) return failure(resolved.errorType);
  const binary =
    deps.binary !== undefined
      ? deps.binary
      : deps.resolveBinary
        ? deps.resolveBinary()
        : resolvePingBinary(deps.isUsableBinary || defaultIsUsableBinary);
  if (!binary) return unsupported();
  const remaining = deadline - nowMs(deps);
  if (remaining <= 0) return failure('timeout');
  const address = resolved.addresses[0];
  const runner = deps.pingRunner || createDefaultPingRunner({ execFileImpl: deps.execFileImpl });
  let result;
  try {
    result = await runner({
      binary,
      ip: address.address,
      family: address.family || familyOf(address.address),
      timeoutMs: remaining,
    });
  } catch (err) {
    return failure(classifyError(err));
  }
  if (result?.unsupported) return unsupported();
  if (result?.ok) {
    return {
      ok: true,
      responseMs: Number.isFinite(result.responseMs) ? result.responseMs : null,
      errorType: '',
      httpStatus: 0,
      certExpiresAt: null,
      redirects: 0,
    };
  }
  return failure(result?.errorType || 'unknown');
}
