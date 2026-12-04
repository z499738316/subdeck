/*
 * AI 网关模块唯一公开入口。
 *
 * 外部（server.js、其它 modules、测试）只能从本文件导入；模块内部文件之间
 * 可以直接互相 import。导出名与 P5 之前的 src/ai-gateway.js、src/ai-budget.js、
 * src/ai-upstream-keys.js、src/ai-gateway-alerts.js 保持同名同语义，方便外部
 * 契约与既有测试按原符号迁移。
 */
export {
  AI_CORS_HEADERS,
  MAX_ASR_BODY_BYTES,
  MAX_ASR_CONCURRENT,
  MAX_ASR_INFLIGHT_BYTES,
  MAX_AUDIO_SECONDS,
  MAX_IMAGE_COUNT,
  MAX_VIDEO_CONTENT_BYTES,
  MAX_VIDEO_SECONDS,
  TTS_DEFAULT_AUTH_MODE,
  TTS_DEFAULT_AZURE_API_VERSION,
  TTS_DEFAULT_CLUSTER,
  TTS_DEFAULT_FORMAT,
  TTS_DEFAULT_PROTOCOL,
  TTS_DEFAULT_RESOURCE_ID,
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_DEFAULT_VOICE,
  TTS_MAX_AUDIO_BYTES,
  TTS_MAX_INPUT_CODEPOINTS,
  TTS_MAX_LINE_BYTES,
  TTS_MAX_RESPONSE_BYTES,
  TTS_PROVIDERS,
  TTS_TEST_AUDIO_MAX_BYTES,
  TTS_TEST_AUDIO_TEXT,
} from './constants.js';
export {
  acquireAsrCapacity,
  asrCapacityState,
  clearCooldown,
  clearCooldownUntil,
  getCooldownUntil,
  isCountTokensUnsupported,
  markCooldown,
  markCountTokensUnsupported,
  nextRandom,
  resetAiGatewayState,
  setAiGatewayRandomSource,
  setCooldownUntil,
} from './state.js';
export {
  AiUpstreamError,
  anthropicErrorType,
  openAiErrorType,
  sendAnthropicError,
  sendOpenAiError,
} from './errors.js';
export {
  isSseKeepAliveFrame,
  sanitizeOpenAiErrorChunk,
  sanitizeSseErrorBlock,
} from './sanitize.js';
export {
  buildUpstreamUrl,
  fetchAiUpstream,
  fetchAiUpstreamRaw,
  readResponseText,
  resourceKey,
  sanitizeUpstreamError,
  upstreamRedactValues,
  upstreamSecretCandidates,
} from './http.js';
export {
  DEFAULT_MODEL_WEIGHT,
  MAX_MODEL_WEIGHT,
  MIN_MODEL_WEIGHT,
  buildChatCandidates,
  buildNonChatCandidates,
  clientModelLabel,
  enabledAiResources,
  findEndpointByTypes,
  isAiResourceReady,
  isNormalStrategy,
  missingEndpointMessage,
  nonChatTypeLabel,
  normalCandidates,
  normalizeClientModel,
  orderCandidates,
  resolveNonChatCandidates,
  resourceModelType,
  selectUpstreamEndpoint,
  targetPool,
} from './routing/candidates.js';
export { requestWithFailover } from './routing/failover.js';
export { assertTtsResavePreflight, requestNonChatWithFailover } from './routing/nonchat.js';
export {
  gatewayModelList,
  listAiAggregateModels,
  sendGatewayInfo,
  sendModel,
  sendModels,
} from './models.js';
export {
  collectGatewayTokens,
  setGatewayRequestId,
  validateAnthropicMessagesBody,
  validateAnthropicVersionHeader,
  withDefaultThinkingDisabled,
} from './protocol/validate.js';
export { handleMessagesRequest } from './handlers/messages.js';
export { handleChatCompletionsRequest } from './handlers/chat.js';
export { handleResponsesRequest } from './handlers/responses.js';
export { handleCountTokensRequest } from './handlers/count-tokens.js';
export { handleEmbeddingsRequest, handleRerankRequest } from './providers/nonchat-io.js';
export { handleAudioSpeechRequest } from './handlers/speech.js';
export { handleAudioTranscriptionRequest } from './handlers/transcription.js';
export { handleImageGenerationRequest, handleModerationRequest } from './handlers/images.js';
export {
  handleVideoContentRequest,
  handleVideoCreateRequest,
  handleVideoQueryRequest,
} from './handlers/video.js';
export {
  buildTtsUpstreamRequest,
  collectTtsProviderResponse,
  collectVolcTtsAudio,
  resolveTtsProvider,
  resolveTtsRequest,
} from './providers/tts/index.js';
export {
  analyzeAsrMultipart,
  extractMultipartFields,
  extractMultipartFileBuffer,
  multipartBoundary,
  multipartFieldValues,
  parseMultipartContentType,
  rewriteMultipartField,
} from './providers/multipart.js';
export { estimateMp3Seconds, estimateWavSeconds } from './providers/audio-duration.js';
export { decodeVideoId, signVideoId, verifyVideoId } from './providers/video.js';
export { buildSilentWav, testAiUpstreamKey } from './test-upstream.js';
import { testAiUpstream as testAiUpstreamCore } from './test-upstream.js';
import { firstEnabledKey as firstEnabledUpstreamKey } from './upstream-keys.js';
/** 旧调用兼容：未显式提交 apiKey 时回退第一把启用密钥。 */
export function testAiUpstream(options = {}) {
  return testAiUpstreamCore({
    ...options,
    resolveKey: options.resolveKey || ((id) => firstEnabledUpstreamKey(id)),
  });
}
export {
  AI_BUDGET_SCOPE_LABELS,
  assertNonChatAggregateBudget,
  budgetBlockMessage,
  budgetHttpError,
  checkBudgetScope,
  estimateRequestCost,
  getAiUsageReport,
  getBudgetUsage,
  pruneAiUsageCounters,
  readAiBudgetEnforcement,
  readBudgetText,
  recordAiUsage,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
} from './usage/index.js';
export {
  AI_GATEWAY_ERROR_CATEGORY_ORDER,
  AI_GATEWAY_ERROR_COOLDOWN_MINUTES,
  AI_GATEWAY_ERROR_EVENT,
  AI_GATEWAY_ERROR_THRESHOLD,
  AI_GATEWAY_ERROR_WINDOW_MS,
  aiGatewayAlertStateSize,
  buildAiGatewayAlertNotification,
  categorizeAiGatewayFailure,
  configureAiGatewayAlertsForTest,
  recordAiGatewayFailure,
  resetAiGatewayAlertsForTest,
  sanitizeAiGatewayAlertName,
} from './alerts.js';
export {
  AI_UPSTREAM_KEY_MAX,
  AI_UPSTREAM_KEY_MAX_ATTEMPTS,
  AI_UPSTREAM_KEY_MAX_LENGTH,
  AI_UPSTREAM_KEY_NAME_MAX,
  UPSTREAM_KEY_COOLDOWNS,
  countKeys,
  createUpstreamKey,
  deleteUpstreamKey,
  enabledKeyCount,
  firstEnabledKey,
  hasEnabledKey,
  keyLogIdentity,
  listUpstreamKeys,
  clearUpstreamKeyCooldown,
  findUpstreamKeyEntry,
  markUpstreamKeyFailure,
  markUpstreamKeySuccess,
  normalizeUpstreamKeyInput,
  orderUpstreamKeys,
  resetUpstreamKeyState,
  selectUpstreamKeys,
  updateUpstreamKey,
  upstreamKeyErrorCode,
} from './upstream-keys.js';
export { createAiGatewayHandler } from './public/dispatch.js';
export { fetchAiModels } from './fetch-models.js';
