/*
 * 资源域私有依赖桥（S6-6b-1）：把既有 ai-config/、normalize/ 私有目录符号集中转出，
 * 供 core/ 内其他文件引用。本文件只做 import/re-export，不含领域逻辑；它同时是这两个
 * 私有目录的唯一 owner（PRIVATE_DIRS）。
 */
export { normalizeAiModelConfig } from '../ai-config/model-config.js';
export { normalizeAiBaseUrl } from '../ai-config/endpoints.js';
export { TTS_LEGACY_TYPE_CONFIG_KEYS } from '../ai-config/type-config-specs.js';
export { AI_MAX_KEY_LENGTH, AI_PROTOCOLS, AI_THINKING_POLICIES } from '../ai-config/common.js';
export { normalizeResourceFields } from '../normalize/index.js';
