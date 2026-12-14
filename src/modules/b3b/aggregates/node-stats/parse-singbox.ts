/*
 * 受限 sing-box JSON 解析（4.9.0）：只读取 outbounds 数组，只统计代理出站。
 * 缺失/非数组/JSON 损坏/根非对象一律 parse_failed，不返回部分计数。
 */
import { NodeStatsParseError } from './parse-yaml.js';

const NON_NODE_TYPES = new Set([
  'selector',
  'urltest',
  'url-test',
  'direct',
  'block',
  'dns',
  'reject',
]);

function fail(message: string): never {
  throw new NodeStatsParseError(message);
}

/** 读取 outbounds 中的代理出站（过滤选择器/直连/拦截/DNS 等非节点出站）。 */
export function parseSingboxOutbounds(text: unknown): Array<Record<string, unknown>> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(String(text ?? ''));
  } catch {
    fail('JSON 无法解析');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('JSON 根不是对象');
  const outbounds: unknown = parsed.outbounds;
  if (!Array.isArray(outbounds)) fail('缺少 outbounds 数组');
  const nodes: Array<Record<string, unknown>> = [];
  for (const item of outbounds) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('出站不是对象');
    const type = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
    if (!type) fail('出站缺少 type');
    if (NON_NODE_TYPES.has(type)) continue;
    nodes.push(item);
  }
  return nodes;
}

export { NON_NODE_TYPES };
