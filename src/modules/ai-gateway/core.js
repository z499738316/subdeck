/*
 * B5a 网关 core 公共入口（纯/注入式）：不绑定旧 db/crypto/settings/通知。
 * 跨模块（b5a）只从这里取网关协议实现；旧 HTTP 仍走 service.js。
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
  TTS_MAX_AUDIO_BYTES,
  TTS_MAX_INPUT_CODEPOINTS,
  TTS_MAX_RESPONSE_BYTES,
} from './constants.js';
export {
  AiUpstreamError,
  anthropicErrorType,
  openAiErrorType,
  sendAnthropicError,
  sendOpenAiError,
} from './errors.js';
export {
  buildUpstreamUrl,
  fetchAiUpstream,
  fetchAiUpstreamRaw,
  readResponseText,
  sanitizeUpstreamError,
  upstreamRedactValues,
  upstreamSecretCandidates,
} from './http.js';
export { gatewayModelList, sendGatewayInfo, sendModel, sendModels } from './models-view.js';
export {
  collectGatewayTokens,
  setGatewayRequestId,
  validateAnthropicMessagesBody,
  validateAnthropicVersionHeader,
} from './protocol/validate.js';
export { withDefaultThinkingDisabled } from './protocol/thinking.js';
export {
  analyzeAsrMultipart,
  extractMultipartFields,
  extractMultipartFileBuffer,
  multipartBoundary,
  multipartFieldValues,
  parseMultipartContentType,
  rewriteMultipartField,
} from './providers/multipart.js';
export { handleEmbeddingsRequest, handleRerankRequest } from './providers/nonchat-io.js';
export { estimateMp3Seconds, estimateWavSeconds } from './providers/audio-duration.js';
export {
  deriveVideoSigningKey,
  resolveVideoSeconds,
  rewriteVideoPayload,
  signVideoId,
  validateRequestedVideoSeconds,
  verifyVideoId,
  videoEndpointPath,
  videoMaxSeconds,
} from './providers/video-signing.js';
export { handleMessagesRequest } from './handlers/messages.js';
export { handleChatCompletionsRequest } from './handlers/chat.js';
export { handleResponsesRequest } from './handlers/responses.js';
export { handleCountTokensRequest } from './handlers/count-tokens.js';
export { handleAudioSpeechRequest } from './handlers/speech.js';
export { handleAudioTranscriptionRequest } from './handlers/transcription.js';
export { handleImageGenerationRequest, handleModerationRequest } from './handlers/images.js';
export {
  handleVideoContentRequest,
  handleVideoCreateRequest,
  handleVideoQueryRequest,
} from './handlers/video.js';
export {
  applyAiUsage,
  createAiGatewayFailureReporter,
  gatewayFailureFields,
  recordGatewayCandidate,
  recordGatewayError,
  recordGatewayRequestBody,
  recordGatewayUsage,
  recordGatewayUpstreamKey,
  setUpstreamContext,
} from './public/usage-context-core.js';
export {
  activeAbortTracker,
  createAbortTracker,
  markCandidateSelected,
  runWithAbortTracker,
} from './abort-tracker.js';
export { createGatewayState } from './state.js';
export { budgetHttpError } from './usage/budget-core.js';
export { createBudgetModule } from './usage/budget-factory.js';
export { createUsageCounters } from './usage/counters-factory.js';
export { testAiUpstream } from './test-upstream.js';
