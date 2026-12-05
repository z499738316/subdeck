/*
 * B5b MCP 网关每实例状态：SSE 流注册表与四维限流桶。
 * 模块不持有可变全局；每个 app 实例通过 createGatewayState() 获取独立状态。
 * 注册表与限流器各自在独立子模块维护，这里只创建容器并合并 API。
 */
import { createRateLimiter } from './state-rate-limit.js';
import { createStreamRegistry } from './state-streams.js';

export function createGatewayState() {
  const streamsByToken = new Map();
  const allStreams = new Set();
  const rateBuckets = new Map();
  return {
    streamsByToken,
    allStreams,
    rateBuckets,
    ...createStreamRegistry(streamsByToken, allStreams),
    ...createRateLimiter(rateBuckets),
  };
}
