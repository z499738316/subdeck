/*
 * 路由候选公开入口（2.6.0）：语义为 target/模型行候选；新代码直接使用
 * target-candidates 的 {resource,row} 候选。2.6.0 的资源列表兼容包装
 * （非对话候选、候选顺序、按名称取候选）与模式判断包装已于 Phase 5 批 1（D-8）移除。
 */
import {
  AI_TARGET_WEIGHT_DEFAULT,
  AI_TARGET_WEIGHT_MAX,
  AI_TARGET_WEIGHT_MIN,
} from '../../../shared/ai/aggregate-targets.js';

export const DEFAULT_MODEL_WEIGHT = AI_TARGET_WEIGHT_DEFAULT;
export const MIN_MODEL_WEIGHT = AI_TARGET_WEIGHT_MIN;
export const MAX_MODEL_WEIGHT = AI_TARGET_WEIGHT_MAX;

export {
  buildChatCandidates,
  buildNonChatCandidates,
  enabledAiResources,
  orderCandidatesByMode,
  selectUpstreamEndpoint,
  targetPool,
} from './target-candidates.js';
export {
  clientModelLabel,
  endpointWire,
  findEndpointByTypes,
  isAiResourceReady,
  missingEndpointMessage,
  normalizeClientModel,
  resourceEndpointTypes,
} from '../internal/candidates-common.js';
export {
  NONCHAT_ENTRIES,
  nonChatTypeLabel,
  resourceModelType,
} from '../internal/nonchat-candidates.js';

/** chat 入站只服务 chat 类型目标；非对话入口用各自的 modelTypes。 */
export const CHAT_MODEL_TYPES = ['chat'];
