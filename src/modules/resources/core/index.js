// 资源域公共导出（S6-6b-1）：只做 re-export，由根门面 src/resources.js 转出。
export { AI_AUTH_MODES } from '../../../shared/ai/protocol/index.js';
export {
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPES,
  RULE_TYPE_PROXY,
  normalizeRuleType,
} from '../../../legado-rules.js';
export { AI_MAX_KEY_LENGTH, AI_PROTOCOLS, AI_THINKING_POLICIES } from './shared-deps.js';
export { allocateResourceSlug, nextResourceId, resourceSlugTaken } from '../../slug/service.js';
export {
  normalizeAiBaseUrl,
  normalizeAiModelConfig,
  TTS_LEGACY_TYPE_CONFIG_KEYS,
} from './shared-deps.js';
export { AI_PROTOCOL_INFO, BEHAVIORS, FORMATS, KINDS } from './constants.js';
export { KIND_INFO, RULE_TYPE_INFO, resourcePublicPath } from './kind-info.js';
export {
  SOURCE_SYNC_DEFAULT_INTERVAL,
  SOURCE_SYNC_MAX_INTERVAL,
  SOURCE_SYNC_MIN_INTERVAL,
  normalizeInterval,
  normalizeSourceInterval,
} from './intervals.js';
export { normalizeResourceInput } from './normalize.js';
export { computeStats, isRuleLine, renderPublicContent, splitLines } from './content.js';
export { buildResourceContext } from './context.js';
