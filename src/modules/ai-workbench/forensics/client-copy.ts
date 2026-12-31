/*
 * 虚拟客户端模拟器固定文案表与摘要模板（Phase 4 批 2，01 §4.9-f/g）：
 * 单一常量来源；错误 message / notes 元素 / summary 只由本表 + 计数 + 库内目标名拼成，
 * 不回显任何响应正文派生串（节点名/站点/书源/模型/工具名/协议版本串/content-type 原文）。
 */
import { AGGREGATE_KIND_LABELS, CLIENT_LABELS, type ClientToolName } from './client-tool-names.js';

export const CLIENT_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  target_not_found: '目标对象不存在',
  target_disabled: '目标已停用，公开入口对客户端不可见',
  target_expired: '目标已到期，公开入口对客户端不可见',
  credential_unavailable: '没有可用的客户端凭据（访问密钥或令牌缺失、停用或不可解）',
  auth_failed: '携带有效凭据仍被拒绝，或匿名请求未被拒绝',
  http_error: '公开入口返回错误状态',
  rate_limited: '请求过于频繁，被公开入口限流',
  format_invalid: '响应内容无法按预期格式解析',
  empty_content: '响应内容为空，客户端无可用条目',
  timeout: '请求超时',
  response_too_large: '响应内容超过大小上限',
  rpc_error: 'MCP 端点返回 JSON-RPC 错误',
  cache_cold: '工具清单缓存未预热（本批不触发上游刷新）',
  internal_error: '模拟过程发生内部错误',
});

export const CLIENT_ERROR_MESSAGE_TABLE: readonly string[] = Object.freeze(
  Object.values(CLIENT_ERROR_MESSAGES),
);

export const CLIENT_KIND_MISMATCH_PREFIX = '目标对象类型不符（需要「';
export const CLIENT_KIND_MISMATCH_SUFFIX = '」类聚合）';

export const CLIENT_NOTES: Readonly<Record<string, string>> = Object.freeze({
  latency: '耗时为服务端处理时间，不含网络往返与反向代理层',
  noSecondaryLinks: '未继续拉取响应内的订阅 / 子源链接（真实客户端会继续拉取）',
  noInference: '未发起模型推理，不验证上游模型可用性，不消耗额度',
  mcpVirtualAuth: 'MCP 鉴权为虚拟上下文，仅匿名探针走真实拒绝路径',
  staleSnapshot: '返回的是过期快照（生成失败回退）',
  partialMembers: '部分成员不可用，内容不完整',
  emptyGroups: '策略组为空（mihomo 仍可加载）',
  emptyRules: '规则为空（mihomo 默认直连）',
  anonymousReadable: '目标未配置访问密钥，匿名可读',
  toolsTruncated: '工具清单超过分页上限，计数可能偏小',
});

export const CLIENT_NOTE_TABLE: readonly string[] = Object.freeze(Object.values(CLIENT_NOTES));

export const CLIENT_BUILTIN_MCP_NAME = '内置 MCP 端点';

/** target_kind_mismatch 固定文案（只插入封闭的聚合类型中文名）。 */
export function kindMismatchMessage(expectedKind: string): string {
  const label = AGGREGATE_KIND_LABELS[expectedKind] ?? '';
  return `${CLIENT_KIND_MISMATCH_PREFIX}${label}${CLIENT_KIND_MISMATCH_SUFFIX}`;
}

/** 错误消息取表（未知类别回退 internal_error 固定文案，不拼入原始异常文本）。 */
export function messageFor(code: string): string {
  return CLIENT_ERROR_MESSAGES[code] ?? CLIENT_ERROR_MESSAGES.internal_error;
}

function appendNotesHint(base: string, notesCount: number): string {
  const text = notesCount > 0 ? `${base}；提示 ${notesCount} 条` : base;
  return text.length > 200 ? text.slice(0, 200) : text;
}

/** 正常摘要固定句式（≤200 字；服务端处理耗时 + 计数 + 目标名）。 */
export function normalSummary(
  toolName: ClientToolName,
  targetPrefix: string,
  targetName: string,
  detail: string,
  latencyMs: number,
  notesCount: number,
): string {
  const label = CLIENT_LABELS[toolName];
  const base = `${label} 客户端视角：${targetPrefix}「${targetName}」正常，${detail}，耗时 ${latencyMs} 毫秒`;
  return appendNotesHint(base, notesCount);
}

/** 异常摘要固定句式（失败类别固定文案；≤200 字）。 */
export function errorSummary(
  toolName: ClientToolName,
  targetPrefix: string,
  targetName: string,
  message: string,
  notesCount: number,
): string {
  const label = CLIENT_LABELS[toolName];
  const base = `${label} 客户端视角：${targetPrefix}「${targetName}」异常：${message}`;
  return appendNotesHint(base, notesCount);
}
