/*
 * 聚合归一化共享常量（S4-3 从 src/aggregates.js 搬移，唯一定义）。
 * src/aggregates.js 从这里 import 并以同名再导出；本目录不反向 import aggregates.js。
 */
import { RULE_TYPE_PROXY } from '../../../legado/rules/index.js';

/*
 * AI 聚合目标模型（2.6.0）：唯一事实源在 shared/ai/aggregate-targets.js。
 * 这里只做常量再导出，本目录不反向 import aggregates.js。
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
