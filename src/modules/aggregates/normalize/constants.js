/*
 * 聚合归一化共享常量（S4-3 从 src/aggregates.js 搬移，唯一定义）。
 * src/aggregates.js 从这里 import 并以同名再导出；本目录不反向 import aggregates.js。
 */
import { RULE_TYPE_PROXY } from '../../../legado-rules.js';

export const AGGREGATE_KINDS = ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile'];

// 切换策略保留「首个生效」「权重」「常规」三个值；random / round_robin 仅用于
// 兼容旧数据，读取和写入都会归一化为 weighted。
// normal（常规）按客户端请求的 model 在聚合内精确匹配同名资源，权重不参与路由。
export const AI_STRATEGIES = new Set(['first', 'weighted', 'normal']);
export const LEGACY_AI_STRATEGIES = new Set(['random', 'round_robin']);
export const LEGACY_AI_STRATEGY_LABELS = {
  random: '随机切换',
  round_robin: '轮询',
};
export const DEFAULT_AI_MODEL_WEIGHT = 10;
export const MIN_AI_MODEL_WEIGHT = 1;
export const MAX_AI_MODEL_WEIGHT = 100;

export const DEFAULT_RULES_AGGREGATE_CONFIG = {
  ruleType: RULE_TYPE_PROXY,
  behavior: 'classical',
  format: 'text',
};

export const DEFAULT_AGGREGATE_OPTIONS = {
  mixedPort: 7890,
  allowLan: false,
  ipv6: true,
  dns: 'fake-ip',
};
