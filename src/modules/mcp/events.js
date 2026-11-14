import crypto from 'node:crypto';

import {
  clearNotificationEventState,
  clearNotificationEventStatePrefix,
} from '../notifications/service.js';
import { dispatchEvent } from '../../notifications.js';

/*
 * MCP 巡检通知：失败类别、工具 diff、事件去重清理。
 *
 * 正文只包含对象名、类别、工具名与数量；不包含 URL、host、Token、参数值。
 */

export const MCP_CHECK_FAILED_EVENT = 'mcp_check_failed';
export const MCP_TOOLS_CHANGED_EVENT = 'mcp_tools_changed';

const CHECK_ERROR_CATEGORY = new Map([
  ['upstream_unavailable', '连接失败'],
  ['connect', '连接失败'],
  ['connection_failed', '连接失败'],
  ['network', '连接失败'],
  ['upstream_timeout', '超时'],
  ['timeout', '超时'],
  ['unauthorized', '鉴权失败'],
  ['forbidden', '鉴权失败'],
  ['auth', '鉴权失败'],
  ['upstream_protocol_error', '协议不兼容'],
  ['protocol', '协议不兼容'],
  ['invalid_response', '协议不兼容'],
  ['upstream_response_too_large', '响应过大'],
  ['upstream_output_too_large', '响应过大'],
  ['response_too_large', '响应过大'],
  ['tool_name_conflict', '工具名冲突'],
  ['tool_conflict', '工具名冲突'],
  ['name_conflict', '工具名冲突'],
  ['tool_limit_exceeded', '工具数超限'],
  ['tool_limit', '工具数超限'],
  ['too_many_tools', '工具数超限'],
  ['empty_tools', '工具为空'],
  ['no_tools', '工具为空'],
]);

export function checkErrorCategory(result = {}) {
  const code = String(result.errorCode || '').trim();
  if (CHECK_ERROR_CATEGORY.has(code)) return CHECK_ERROR_CATEGORY.get(code);
  if (!code) return result.status === 'on' ? '工具为空' : '检查失败';
  return '未知错误';
}

export function computeToolDiff(previousTools, nextTools) {
  const before = new Set(
    (Array.isArray(previousTools) ? previousTools : [])
      .map((tool) => String(tool?.name || ''))
      .filter(Boolean),
  );
  const after = new Set(
    (Array.isArray(nextTools) ? nextTools : [])
      .map((tool) => String(tool?.name || ''))
      .filter(Boolean),
  );
  const added = [...after].filter((name) => !before.has(name)).sort();
  const removed = [...before].filter((name) => !after.has(name)).sort();
  return { added, removed, toolCount: after.size };
}

function formatToolNames(names, limit = 10) {
  const sliced = names.slice(0, limit).map((name) => String(name).slice(0, 40));
  const suffix = names.length > limit ? ` 等 ${names.length} 个` : '';
  return `${sliced.join(', ')}${suffix}`;
}

function diffDigest({ added, removed, toolCount }) {
  const raw = `${added.join('\u0000')}|${removed.join('\u0000')}|${toolCount}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

export function notifyToolsChanged({ key, name, added, removed, toolCount }) {
  if (!added.length && !removed.length) return;
  const lines = [`对象：${name}`];
  if (added.length)
    lines.push(`新增 ${added.length} 个工具（默认关闭）：${formatToolNames(added)}`);
  if (removed.length)
    lines.push(`删除 ${removed.length} 个工具（开关已清理）：${formatToolNames(removed)}`);
  lines.push(`当前工具总数 ${toolCount}`);
  dispatchEvent({
    eventType: MCP_TOOLS_CHANGED_EVENT,
    eventKey: `${key}:${diffDigest({ added, removed, toolCount })}`,
    objectName: name,
    title: `MCP 工具变更 · ${name}`,
    message: lines.join('\n'),
  });
}

export function clearCheckFailed(key) {
  clearNotificationEventState(MCP_CHECK_FAILED_EVENT, key);
}

/** 对象停用/删除/改配置后清理事件去重状态，避免重新启用被旧状态抑制。 */
export function clearObjectEventState(key) {
  clearCheckFailed(key);
  clearNotificationEventStatePrefix(MCP_TOOLS_CHANGED_EVENT, `${key}:`);
}

export function notifyCheckFailed({ key, name, result }) {
  const category = checkErrorCategory(result);
  dispatchEvent({
    eventType: MCP_CHECK_FAILED_EVENT,
    eventKey: key,
    objectName: name,
    title: `MCP 巡检失败 · ${name}`,
    message: [`对象：${name}`, `类别：${category}`, `工具数：${result.toolCount || 0}`].join('\n'),
  });
}
