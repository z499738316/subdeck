/*
 * 错误 details 白名单（B1 + B3b）：只有登记过的 code 才允许携带 details，
 * 且每个 code 的字段/长度/元素数量都固定清洗，绝不透传任意对象。
 */
import { sanitizeText } from './text.js';

// B5b：MCP 网关 tool 相关错误只允许回传有界 tool 名。
function normalizeToolDetails(code, details) {
  if (
    code !== 'unknown_tool' &&
    code !== 'tool_disabled' &&
    code !== 'tool_not_found' &&
    code !== 'confirmation_required'
  ) {
    return null;
  }
  const tool = sanitizeText(details?.tool, 128);
  return tool ? { tool } : null;
}

export function normalizeDetails(code, details) {
  if (code === 'unknown_query_parameter') {
    const parameter = sanitizeText(details?.parameter, 128);
    return parameter ? { parameter } : null;
  }
  if (code === 'invalid_expression') {
    const index = Number(details?.index);
    const length = Number(details?.length);
    return {
      index: Number.isFinite(index) && index >= 0 ? Math.min(Math.floor(index), 1_000_000_000) : 0,
      length:
        Number.isFinite(length) && length >= 1 ? Math.min(Math.floor(length), 1_000_000_000) : 1,
    };
  }
  if (code === 'invalid_state_transition' || code === 'check_run_not_finished') {
    const status = String(details?.status || '');
    return ['queued', 'running', 'finished', 'failed', 'cancelled'].includes(status)
      ? { status }
      : null;
  }
  if (code === 'check_run_active') {
    const activeRunId = sanitizeText(details?.activeRunId, 64);
    return /^[A-Za-z0-9._-]{1,64}$/.test(activeRunId) ? { activeRunId } : null;
  }
  if (code === 'unsupported_export_type') {
    const type = String(details?.type || '');
    return ['subscription', 'book-source', 'tvbox'].includes(type) ? { type } : null;
  }
  if (code === 'rate_limited') {
    const nextAllowedAt = String(details?.nextAllowedAt || '');
    return /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(nextAllowedAt) ? { nextAllowedAt } : null;
  }
  if (code === 'validation_failed') {
    if (!Array.isArray(details?.reasons)) return null;
    const reasons = details.reasons
      .slice(0, 10)
      .map((item) => sanitizeText(item, 200))
      .filter(Boolean);
    return reasons.length ? { reasons } : null;
  }
  if (code === 'upstream_error') {
    const reason = String(details?.reason || '');
    return ['auth', 'invalid_response', 'network'].includes(reason) ? { reason } : null;
  }
  if (code === 'conflict') {
    return details?.reason === 'source_disabled' ? { reason: 'source_disabled' } : null;
  }
  if (code === 'links_not_prepared') {
    // B3b：只允许有界、脱敏的订阅标识数组（ID/显示名），不放过 token/URL/快照。
    if (!Array.isArray(details?.missing)) return null;
    const missing = details.missing
      .slice(0, 100)
      .map((item) => sanitizeText(item, 128))
      .filter(Boolean);
    return missing.length ? { missing } : null;
  }
  return normalizeToolDetails(code, details);
}
