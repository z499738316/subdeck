import { HttpError } from '../../../infra/errors.js';
import { AI_TTS_RESAVE_REASON_TEXT, ttsResaveReasons } from '../../../shared/ai/protocol/index.js';
import { aiWithRowOverrides } from '../../../shared/ai/models.js';
import { NONCHAT_TIMEOUTS, TTS_MAX_RESPONSE_BYTES } from '../constants.js';
import { AiUpstreamError } from '../errors.js';
import { nonChatCostUnknown, reportNonChatUsage } from '../providers/nonchat-io.js';
import {
  buildTtsUpstreamRequest,
  collectTtsProviderResponse,
  resolveTtsProvider,
  resolveTtsRequest,
  ttsResaveError,
} from '../providers/tts/index.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { assertTtsResavePreflight, requestNonChatWithFailover } from '../routing/nonchat.js';

function speechFailoverOptions({ aggregate, body, clientHeaders, signal, onUpstream, runtime }) {
  return {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.tts.modelTypes,
    endpointTypes: NONCHAT_ENTRIES.tts.endpointTypes,
    entryLabel: NONCHAT_ENTRIES.tts.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.tts,
    maxResponseBytes: TTS_MAX_RESPONSE_BYTES,
    signal,
    clientHeaders,
    onUpstream,
    runtime,
    preflightCandidates: () => assertTtsResavePreflight(aggregate, body?.model, runtime),
    validateResource: (candidate, row) => {
      // 迁移未完成/配置不完整：502 + tts_resource_needs_resave，0 次上游、0 计费。
      // 多类型资源按命中条目的有效 typeConfig 判断（行级优先，否则继承资源级）。
      const effectiveAi = aiWithRowOverrides(candidate.ai, row);
      const reasons = ttsResaveReasons(effectiveAi);
      if (reasons.length) {
        throw ttsResaveError(
          reasons.map((code) => AI_TTS_RESAVE_REASON_TEXT[code] || code).join('、'),
        );
      }
      // 所有 provider 的入参校验先于上游请求：400/502 且 0 次上游调用。
      resolveTtsRequest(candidate, body, effectiveAi);
    },
    // 五个 provider 全部走同一条适配路径；openai/azure 不再透传原始请求/响应。
    prepareUpstreamRequest: ({ resource: candidate, apiKey, ai }) => {
      const resolved = resolveTtsRequest(candidate, body, ai);
      return buildTtsUpstreamRequest({ ai, body, resolved, apiKey });
    },
    processUpstreamResponse: ({
      response: upstream,
      resource: candidate,
      ai,
      signal: abortSignal,
      timeoutMs: bodyTimeoutMs,
    }) => {
      const provider = resolveTtsProvider(ai);
      const resolved = resolveTtsRequest(candidate, body, ai);
      return collectTtsProviderResponse({
        provider,
        response: upstream,
        resolved,
        signal: abortSignal,
        timeoutMs: bodyTimeoutMs,
      });
    },
  };
}

function rethrowSpeechFailure(err, signal) {
  if (signal?.aborted) throw err;
  // TTS 失败一律网关 OpenAI JSON；不把上游原文/detail 拼进客户端响应。
  if (err instanceof AiUpstreamError && err.detail) {
    throw new AiUpstreamError(err.message, {
      status: err.status,
      upstreamStatus: err.upstreamStatus,
      retryable: err.retryable,
      headers: err.extra?.headers || null,
      errorExtra: err.extra?.error || null,
    });
  }
  throw err;
}

export async function handleAudioSpeechRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}) {
  let outcome;
  try {
    outcome = await requestNonChatWithFailover(
      aggregate,
      speechFailoverOptions({ aggregate, body, clientHeaders, signal, onUpstream, runtime }),
    );
  } catch (err) {
    rethrowSpeechFailure(err, signal);
  }

  const { resource, result, model, upstreamModel, row } = outcome;
  if (result?.kind !== 'audio' || !result.audio || !result.bytes) {
    throw new AiUpstreamError('TTS 上游未返回完整音频', { status: 502, retryable: true });
  }
  // 客户端在音频完整产出前断开：不写响应、不计费。
  if (signal?.aborted) throw new HttpError(499, '客户端已断开');
  // 所有 provider 统一在完整音频成功产出、响应写出前计费一次。
  reportNonChatUsage({
    onUsage,
    requestType: 'audio_speech',
    resource,
    model,
    upstreamModel,
    units: { characters: result.characters },
    costUnknown: nonChatCostUnknown(resource, 'characters', result.characters, row),
  });
  res.writeHead(200, {
    'content-type': result.contentType || 'audio/mpeg',
    'content-length': String(result.bytes),
    'cache-control': 'no-store',
  });
  res.end(result.audio);
}
