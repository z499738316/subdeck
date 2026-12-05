/*
 * 旧 HTTP 导出门面：为旧调用方补默认 legacy runtime / 资源查找。
 * 旧测试与 src/http/routes 用到这些符号；3.0 不经过本文件。
 */
import { findResourceById } from '../../db.js';
import * as candidates from './routing/candidates.js';
import * as failover from './routing/failover.js';
import * as nonchat from './routing/nonchat.js';
import * as chat from './handlers/chat.js';
import * as messages from './handlers/messages.js';
import * as responses from './handlers/responses.js';
import * as countTokens from './handlers/count-tokens.js';
import * as nonchatIo from './providers/nonchat-io.js';
import * as speech from './handlers/speech.js';
import * as transcription from './handlers/transcription.js';
import * as images from './handlers/images.js';
import * as video from './handlers/video.js';
import { createLegacyGatewayRuntime } from './legacy-runtime.js';

const legacyRuntime = createLegacyGatewayRuntime();

function withRuntime(fn) {
  return (options = {}) => fn({ ...options, runtime: options.runtime || legacyRuntime });
}

export function requestWithFailover(aggregate, options = {}) {
  return failover.requestWithFailover(aggregate, {
    ...options,
    runtime: options.runtime || legacyRuntime,
  });
}

export function requestNonChatWithFailover(aggregate, options = {}) {
  return nonchat.requestNonChatWithFailover(aggregate, {
    ...options,
    runtime: options.runtime || legacyRuntime,
  });
}

export function assertTtsResavePreflight(aggregate, model) {
  return nonchat.assertTtsResavePreflight(aggregate, model, legacyRuntime);
}

export function buildChatCandidates(aggregate, options = {}) {
  return candidates.buildChatCandidates(aggregate, {
    lookupResource: findResourceById,
    ...options,
  });
}

export function buildNonChatCandidates(aggregate, options = {}) {
  return candidates.buildNonChatCandidates(aggregate, {
    lookupResource: findResourceById,
    ...options,
  });
}

export function targetPool(aggregate, lookupResource = findResourceById) {
  return candidates.targetPool(aggregate, lookupResource);
}

export function enabledAiResources(aggregate) {
  return candidates.enabledAiResources(aggregate, findResourceById);
}

export function isNormalStrategy(aggregate) {
  return candidates.isNormalStrategy(aggregate, findResourceById);
}

export function normalCandidates(aggregate, resources, clientModel, now, options = {}) {
  return candidates.normalCandidates(aggregate, resources, clientModel, now, {
    ...options,
    lookupResource: findResourceById,
  });
}

export function orderCandidates(aggregate, resources, now) {
  return candidates.orderCandidates(aggregate, resources, now);
}

export function resolveNonChatCandidates(aggregate, options = {}) {
  return candidates.resolveNonChatCandidates(aggregate, {
    lookupResource: findResourceById,
    ...options,
  });
}

export const handleMessagesRequest = withRuntime(messages.handleMessagesRequest);
export const handleChatCompletionsRequest = withRuntime(chat.handleChatCompletionsRequest);
export const handleResponsesRequest = withRuntime(responses.handleResponsesRequest);
export const handleCountTokensRequest = withRuntime(countTokens.handleCountTokensRequest);
export const handleEmbeddingsRequest = withRuntime(nonchatIo.handleEmbeddingsRequest);
export const handleRerankRequest = withRuntime(nonchatIo.handleRerankRequest);
export const handleAudioSpeechRequest = withRuntime(speech.handleAudioSpeechRequest);
export const handleAudioTranscriptionRequest = withRuntime(
  transcription.handleAudioTranscriptionRequest,
);
export const handleImageGenerationRequest = withRuntime(images.handleImageGenerationRequest);
export const handleModerationRequest = withRuntime(images.handleModerationRequest);
export const handleVideoContentRequest = withRuntime(video.handleVideoContentRequest);
export const handleVideoCreateRequest = withRuntime(video.handleVideoCreateRequest);
export const handleVideoQueryRequest = withRuntime(video.handleVideoQueryRequest);
