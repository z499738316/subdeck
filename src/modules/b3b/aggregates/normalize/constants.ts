/*
 * 聚合归一化共享常量（S4-3 从 src/aggregates.js 搬移，唯一定义）。
 * src/aggregates.js 从这里 import 并以同名再导出；本目录不反向 import aggregates.js。
 */
import { RULE_TYPE_PROXY } from '../../../legado/rules/index.js';

/*
 * AI 聚合新目标模型（2.6.0）：唯一事实源在 shared/ai/aggregate-targets.js。
 * 这里只 re-export，保留旧常量（AI_STRATEGIES / 权重边界）以免其它模块环依赖；
 * 旧值仅用于读取未迁移配置与兼容导出，新写入不读取。
 */
export {
  AI_AGGREGATE_MODES,
  AI_AGGREGATE_MODE_LABELS,
  AI_AGGREGATE_TARGET_TYPES,
  AI_TARGET_MODEL_MAX,
  AI_TARGET_PRIORITY_DEFAULT,
  AI_TARGET_PRIORITY_MAX,
  AI_TARGET_PRIORITY_MIN,
  AI_TARGET_WEIGHT_DEFAULT,
  AI_TARGET_WEIGHT_MAX,
  AI_TARGET_WEIGHT_MIN,
} from '../../../../shared/ai/aggregate-targets.js';

export const AGGREGATE_KINDS: string[] = [
  'substore',
  'rules',
  'tvbox',
  'ai',
  'book_source',
  'profile',
  'file',
];

// 文件聚合格式：决定可选资源 kind 与公开路径后缀。
export const FILE_FORMATS: ReadonlySet<string> = new Set(['opml', 'raw']);

// 切换策略保留「首个生效」「权重」「常规」三个值；random / round_robin 仅用于
// 兼容旧数据，读取和写入都会归一化为 weighted。
// normal（常规）按客户端请求的 model 在聚合内精确匹配同名资源，权重不参与路由。
export const AI_STRATEGIES: ReadonlySet<unknown> = new Set(['first', 'weighted', 'normal']);
export const LEGACY_AI_STRATEGIES: ReadonlySet<unknown> = new Set(['random', 'round_robin']);
export const LEGACY_AI_STRATEGY_LABELS: Readonly<Record<string, string>> = {
  random: '随机切换',
  round_robin: '轮询',
};
export const DEFAULT_AI_MODEL_WEIGHT = 10;
export const MIN_AI_MODEL_WEIGHT = 1;
export const MAX_AI_MODEL_WEIGHT = 100;

export const DEFAULT_RULES_AGGREGATE_CONFIG: Readonly<{
  ruleType: string;
  behavior: string;
  format: string;
}> = {
  ruleType: RULE_TYPE_PROXY,
  behavior: 'classical',
  format: 'text',
};

export const DEFAULT_AGGREGATE_OPTIONS: Readonly<{
  mixedPort: number;
  allowLan: boolean;
  ipv6: boolean;
  dns: string;
}> = {
  mixedPort: 7890,
  allowLan: false,
  ipv6: true,
  dns: 'fake-ip',
};
