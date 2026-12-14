/*
 * 路由候选公开入口（2.6.0）：保留既有导出名，语义全部改为 target/模型行。
 * 新代码优先直接使用 target-candidates 的 {resource,row} 候选；这里的
 * orderCandidates / normalCandidates / resolveNonChatCandidates 仅作兼容包装。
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
  isNormalStrategy,
  normalCandidates,
  orderCandidates,
  orderCandidatesByMode,
  resolveNonChatCandidates,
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
