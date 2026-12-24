/*
 * 订阅节点测速：固定枚举失败类别与错误映射（security-threats T6）。
 * 失败原因只允许这些枚举；枚举之外的原始错误一律丢弃，不落库、不进响应/日志。
 * 映射集中在本文件；错误消息（含地址/端口）不透传。
 */

export const SPEEDTEST_FAILURES: readonly string[] = Object.freeze([
  'blocked',
  'timeout',
  'refused',
  'reset',
  'dns',
  'tls',
  'proxy',
  'auth',
  'target',
  'invalid',
  'aborted',
  'other',
]);

export type SpeedtestFailure = (typeof SPEEDTEST_FAILURES)[number];

/** Node 错误 code → 固定枚举（其余一律 other）。 */
const ERROR_CODE_MAP: Readonly<Record<string, SpeedtestFailure>> = Object.freeze({
  ECONNREFUSED: 'refused',
  ECONNRESET: 'reset',
  EPIPE: 'reset',
  ETIMEDOUT: 'timeout',
  EAI_AGAIN: 'dns',
  ENOTFOUND: 'dns',
  EACCES: 'blocked',
  EPERM: 'blocked',
  CERT_HAS_EXPIRED: 'tls',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'tls',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'tls',
  ERR_TLS_CERT_ALTNAME_INVALID: 'tls',
  EPROTO: 'tls',
});

/** 错误对象 → 固定枚举；只看 code 与Abort 标记，不读 message。 */
export function classifyFailure(error: unknown): SpeedtestFailure {
  const candidate = error as { code?: unknown; name?: unknown; message?: unknown } | null;
  if (candidate) {
    if (candidate.name === 'AbortError') return 'aborted';
    if (candidate.name === 'TimeoutError') return 'timeout';
    const code = String(candidate.code ?? '');
    if (code === 'ECONNABORTED') return 'timeout';
    const mapped = ERROR_CODE_MAP[code];
    if (mapped) return mapped;
    const message = String(candidate.message ?? '');
    if (/socket hang up/i.test(message)) return 'reset';
    if (/certificate|TLS|SSL/i.test(message)) return 'tls';
  }
  return 'other';
}
