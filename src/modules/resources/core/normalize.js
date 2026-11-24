// 资源输入归一化入口（S6-6b-1 自 src/resources.js 搬入）。
// 归一化实现仍在 modules/resources/normalize/（私有目录，owner core/shared-deps.js），
// 所需常量与 AI 配置归一化由本文件以冻结 deps 注入。
import { BEHAVIORS, FORMATS, KINDS } from './constants.js';
import {
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeInterval,
  normalizeSourceInterval,
} from './intervals.js';
import { normalizeAiModelConfig, normalizeResourceFields } from './shared-deps.js';

const NORMALIZE_DEPS = {
  KINDS,
  BEHAVIORS,
  FORMATS,
  normalizeInterval,
  normalizeSourceInterval,
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeAiModelConfig,
};

/**
 * 归一化并校验用户提交的资源字段；返回 { errors, errorDetails, warnings, value }。
 */
export function normalizeResourceInput(input, existing = null) {
  return normalizeResourceFields(input, existing, NORMALIZE_DEPS);
}
