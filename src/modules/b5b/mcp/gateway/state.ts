/*
 * B5b MCP 网关每实例状态：SSE 流注册表与四维限流桶。
 * 模块不持有可变全局；每个 app 实例通过 createGatewayState() 获取独立状态。
 * 注册表与限流器各自在独立子模块维护，这里只创建容器并合并 API。
 */
import { createRateLimiter } from './state-rate-limit.js';
import { createStreamRegistry } from './state-streams.js';
import type { RateBucket } from './state-rate-limit.js';
import type { StreamEntry } from './state-streams.js';

export function createGatewayState() {
  const streamsByToken = new Map<number, Set<StreamEntry>>();
  const allStreams = new Set<StreamEntry>();
  const rateBuckets = new Map<string, RateBucket>();
  return {
    streamsByToken,
    allStreams,
    rateBuckets,
    ...createStreamRegistry(streamsByToken, allStreams),
    ...createRateLimiter(rateBuckets),
  };
}

/** 每实例网关状态类型（handler/tools-call/index 注入）。 */
export type GatewayState = ReturnType<typeof createGatewayState>;
