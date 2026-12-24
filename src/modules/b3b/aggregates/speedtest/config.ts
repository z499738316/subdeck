/*
 * 订阅节点测速：定值、探测目标解析与内容源投影（service.ts 与 runner.ts 的共同上游）。
 * 位于两者之上以避免导入环；不依赖测速目录内其他模块（除 node-stats 解析器）。
 */
import { resolveSafeTarget, type ResolveSafeHostOptions } from '../../../../infra/outbound-http.js';
import { toSpeedtestNode, type SpeedtestNode } from './nodes.js';
import { parseSingboxOutbounds } from '../node-stats/parse-singbox.js';
import { parseYamlProxies } from '../node-stats/parse-yaml.js';

export const SPEEDTEST_DEFAULT_TARGET = 'https://www.gstatic.com/generate_204';
/** settings 键名（01 §3 做 5；校验见 settings validate-update）。 */
export const SPEEDTEST_TARGET_SETTING_KEY = 'speedtest_target';
/** TCP 层超时毫秒（00 参考值 5s）。 */
export const SPEEDTEST_TCP_TIMEOUT_MS = 5_000;
/** 隧道层超时毫秒（00 参考值 10s；含代理握手 + TLS + 响应头）。 */
export const SPEEDTEST_TUNNEL_TIMEOUT_MS = 10_000;
/** 单聚合并发上限（00 参考值 4）。 */
export const SPEEDTEST_AGGREGATE_CONCURRENCY = 4;
/** 全局在途探测上限（T4：覆盖解析阶段；跨聚合共享）。 */
export const SPEEDTEST_GLOBAL_CONCURRENCY = 16;
/** 同聚合触发冷却毫秒（T4）。 */
export const SPEEDTEST_COOLDOWN_MS = 15_000;

/** 探测目标非法/被阻止：统一抛该错误（调用方记 target_invalid，不透出内网地址文案）。 */
export class SpeedtestTargetError extends Error {
  declare name: string;
  constructor() {
    super('探测目标不可用');
    this.name = 'SpeedtestTargetError';
  }
}

export async function resolveProbeTarget(
  value: unknown,
  lookup?: ResolveSafeHostOptions['lookup'],
): Promise<URL> {
  let url: URL;
  try {
    url = await resolveSafeTarget(value, { lookup });
  } catch {
    throw new SpeedtestTargetError();
  }
  if (url.protocol !== 'https:' || String(value ?? '').length > 2000) {
    throw new SpeedtestTargetError();
  }
  return url;
}

export interface SpeedtestContentSource {
  formatId: 'mihomo' | 'singbox';
  body: string;
}

export async function nodesFromContent(source: SpeedtestContentSource): Promise<SpeedtestNode[]> {
  const raw =
    source.formatId === 'singbox'
      ? parseSingboxOutbounds(source.body)
      : await parseYamlProxies(source.body, {});
  const nodes: SpeedtestNode[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const node = toSpeedtestNode(item as Record<string, unknown>);
    if (node) nodes.push(node);
  }
  return nodes;
}
