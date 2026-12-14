/*
 * B3b ETag / If-Match（01 §5.4、06 裁决 4）：
 * - 强 ETag，由 revision 派生，客户端原样回传；
 * - 只接受单一强 ETag；`*`、多值、弱 ETag（W/）、空白/控制字符一律 412；
 * - 412 响应必须带当前 ETag，且不写库、不写审计（由调用方保证先校验后写）。
 */
import { HttpError } from '../../infra/errors.js';

const ETAG_PATTERN = /^"rev-([1-9][0-9]{0,15})"$/;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符

interface HeaderSink {
  header(name: string, value: string): unknown;
}

interface IfMatchRequest {
  headers?: Record<string, unknown>;
}

/** 由 revision 派生强 ETag。 */
export function etagForRevision(revision: unknown): string {
  const value = Number(revision);
  if (!Number.isSafeInteger(value) || value < 1) return '"rev-1"';
  return `"rev-${value}"`;
}

/**
 * 严格解析 If-Match：只接受 `"rev-<正整数>"`。
 * 返回 revision 整数；缺失/非法/弱/多值/通配一律返回 null。
 */
export function parseIfMatch(header: unknown): number | null {
  if (typeof header !== 'string' || !header) return null;
  if (CONTROL_PATTERN.test(header)) return null;
  const text = header.trim();
  if (text !== header) return null;
  if (text.includes(',')) return null;
  if (text.startsWith('W/')) return null;
  if (text === '*') return null;
  const match = ETAG_PATTERN.exec(text);
  if (!match) return null;
  const revision = Number(match[1]);
  return Number.isSafeInteger(revision) && revision >= 1 ? revision : null;
}

/** 412 统一出口：设置当前 ETag 后抛错（不写库/审计）。 */
export function preconditionFailed(
  reply: HeaderSink,
  currentRevision: unknown,
  message = '请求前置条件不满足',
): HttpError {
  reply.header('ETag', etagForRevision(currentRevision));
  return new HttpError(412, message, { code: 'precondition_failed' });
}

/**
 * 校验 If-Match 与当前 revision 一致；不一致/缺失抛 412。
 * 注意：这只是前置校验，真正防丢更新必须配合条件 UPDATE（WHERE revision = ?）。
 */
export function assertIfMatch(
  request: IfMatchRequest,
  reply: HeaderSink,
  currentRevision: unknown,
): number {
  const revision = parseIfMatch(request.headers?.['if-match']);
  if (revision === null || revision !== Number(currentRevision)) {
    throw preconditionFailed(reply, currentRevision);
  }
  return revision;
}
