/*
 * 服务监控目标变更准备（B4）：规范化比较、确认语义与加密写入值。
 * 与调度器共用 probe-ping 能力缓存；纯目标校验复用 monitor-services/validation。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  formatTargetSummary,
  parseTarget,
  validateTargetForSave,
  validateType,
} from '../../monitor-services/validation.js';
import { conflict, validationFailed } from '../common/errors.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { B4Crypto } from '../common/crypto.js';
import type { MonitorRow, MonitorStore } from './store.js';
import type { StatusPageSettings } from '../status-page/store.js';

export interface PingCapability {
  supported: unknown;
  /** 默认组合根注入的共享能力解析器；缺省时按固定 supported 判定（显式注入/测试 seam）。 */
  resolve?: () => Promise<unknown> | unknown;
}

export interface MonitorTargetInput {
  type?: unknown;
  target?: unknown;
  confirmTargetChange?: unknown;
}

export interface MonitorTargetState {
  db: PlatformDatabase;
  crypto: B4Crypto;
  statusPageStore: { readStatusPageSettings(): StatusPageSettings };
  pingCapability: PingCapability | null;
  dnsLookup: unknown;
  store: MonitorStore;
}

export interface TargetChange {
  type: string;
  targetCipher: string;
  targetSummaryCipher: string;
  clearAssertions: boolean;
}

interface TargetSaveResult {
  ok: boolean;
  canonical?: string;
  message?: string;
}

export function targetValidation(error: string): HttpError {
  return validationFailed(error, 'body.target', error);
}

function targetField(result: TargetSaveResult, key: 'canonical' | 'message'): string {
  const value = result[key];
  if (value === undefined) throw new TypeError(`目标校验结果缺少 ${key}`);
  return value;
}

function assertCanEncrypt(state: MonitorTargetState): void {
  const sample =
    (
      state.db
        .prepare("SELECT target_cipher FROM service_monitors WHERE target_cipher <> '' LIMIT 1")
        .get() as { target_cipher: string } | undefined
    )?.target_cipher || state.statusPageStore.readStatusPageSettings().tokenCipher;
  if (!state.crypto.keyPresent) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  if (sample && state.crypto.decrypt(sample) === null) {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
}

export function decryptExistingTarget(state: MonitorTargetState, row: MonitorRow): string {
  const target = state.store.decryptMonitorTarget(row);
  if (target === null) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  return target;
}

export async function ensurePingSupported(state: MonitorTargetState): Promise<boolean> {
  const capability = state.pingCapability;
  if (!capability) return false;
  if (typeof capability.resolve !== 'function') return Boolean(capability.supported);
  try {
    const resolved = await capability.resolve();
    const supported = (resolved as { supported?: unknown } | null | undefined)?.supported;
    return Boolean(supported);
  } catch {
    return Boolean(capability.supported);
  }
}

export async function resolveNewTarget(
  state: MonitorTargetState,
  type: string,
  rawTarget: unknown,
): Promise<{ canonical: string; summary: string }> {
  const result: TargetSaveResult = await validateTargetForSave(type, String(rawTarget ?? ''), {
    resolver: state.dnsLookup,
  });
  if (!result.ok) throw targetValidation(targetField(result, 'message'));
  if (type === 'ping' && !(await ensurePingSupported(state))) {
    throw validationFailed('当前环境不支持 Ping，可使用 HTTP/TCP 监控', 'body.type', 'Ping 不支持');
  }
  assertCanEncrypt(state);
  const canonical = targetField(result, 'canonical');
  return { canonical, summary: formatTargetSummary(type, canonical) };
}

export function encryptFields(
  state: MonitorTargetState,
  canonical: string,
  summary: string,
): { targetCipher: string; targetSummaryCipher: string } {
  assertCanEncrypt(state);
  return {
    targetCipher: state.crypto.encrypt(String(canonical)),
    targetSummaryCipher: state.crypto.encrypt(String(summary)),
  };
}

function canonicalTargetOf(state: MonitorTargetState, row: MonitorRow): string | null {
  const parsed = parseTarget(row.type, decryptExistingTarget(state, row));
  return parsed.ok ? parsed.canonical : null;
}

function targetChangedOf(
  state: MonitorTargetState,
  row: MonitorRow,
  input: MonitorTargetInput,
  typeChanged: boolean,
): boolean {
  if (typeChanged) return true;
  if (input.target === undefined) return false;
  const submitted = parseTarget(row.type, String(input.target));
  if (!submitted.ok) throw targetValidation(submitted.error);
  return canonicalTargetOf(state, row) !== submitted.canonical;
}

export async function prepareTargetChange(
  state: MonitorTargetState,
  input: MonitorTargetInput,
  row: MonitorRow,
): Promise<TargetChange | null> {
  const typeResult = input.type === undefined ? null : validateType(input.type);
  if (typeResult?.error) throw validationFailed(typeResult.error, 'body.type', typeResult.error);
  const nextType = typeResult ? typeResult.value : row.type;
  const typeChanged = nextType !== row.type;
  if (!targetChangedOf(state, row, input, typeChanged)) return null;
  if (input.confirmTargetChange !== true) {
    throw conflict('修改类型或目标会清空历史心跳，需确认后重试');
  }
  const rawTarget =
    input.target !== undefined ? String(input.target) : decryptExistingTarget(state, row);
  const resolved = await resolveNewTarget(state, nextType, rawTarget);
  const cipher = encryptFields(state, resolved.canonical, resolved.summary);
  return {
    type: nextType,
    targetCipher: cipher.targetCipher,
    targetSummaryCipher: cipher.targetSummaryCipher,
    clearAssertions: typeChanged,
  };
}
