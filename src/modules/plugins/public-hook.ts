/*
 * 公开规则输出 hook 适配器（§4.1/§4.1.1）：
 * - 显式映射 4 键输入；非法映射按 runner_error 记录并 fail-open；
 * - 成功且正文变化时移除存在的计数头；正文不变/失败保留全部原头；
 * - 任何插件执行异常都 fail-open 原文，绝不向公开响应泄漏错误。
 */
import { mapProxyFormatInput, mapRulesAggregateInput } from './mapping.js';
import type { PluginInput } from './types.js';

export interface PublicRulesTransformPort {
  applyRulesTransform(aggregateId: number, input: PluginInput): Promise<string | null>;
  recordMappingFailure(aggregateId: number): unknown;
}

export interface PublicRuleBuildResult {
  body: string;
  contentType: string;
}

const COUNT_HEADERS = ['X-SubDeck-Rules', 'X-SubDeck-Skipped', 'X-SubDeck-Converted'];

async function runWithPort(
  port: PublicRulesTransformPort | null | undefined,
  aggregateId: number,
  input: PluginInput | null,
  original: string,
): Promise<string> {
  if (!port) return original;
  if (!input) {
    try {
      port.recordMappingFailure(aggregateId);
    } catch {
      /* 映射失败记录异常同样 fail-open 原文 */
    }
    return original;
  }
  try {
    const output = await port.applyRulesTransform(aggregateId, input);
    return typeof output === 'string' ? output : original;
  } catch {
    return original;
  }
}

export async function transformAggregate(
  port: PublicRulesTransformPort | null | undefined,
  aggregateId: number,
  internalRuleType: unknown,
  result: PublicRuleBuildResult,
): Promise<string> {
  const input = mapRulesAggregateInput({
    internalRuleType,
    contentType: result.contentType,
    content: result.body,
  });
  return runWithPort(port, aggregateId, input, result.body);
}

export async function transformFormat(
  port: PublicRulesTransformPort | null | undefined,
  aggregateId: number,
  internalFormat: unknown,
  result: PublicRuleBuildResult,
): Promise<string> {
  const input = mapProxyFormatInput({
    internalFormat,
    contentType: result.contentType,
    content: result.body,
  });
  return runWithPort(port, aggregateId, input, result.body);
}

export function applyCountHeaders(
  headers: Record<string, string>,
  originalBody: string,
  outputBody: string,
): void {
  if (outputBody === originalBody) return;
  for (const name of COUNT_HEADERS) delete headers[name];
}
