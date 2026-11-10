import {
  aiModelTypeInfo,
  findAiEndpoint,
  inferAiModelType,
  normalizeAiModelType,
} from '../../../shared/ai/protocol/index.js';
import { HttpError } from '../../../errors.js';
import { getCooldownUntil } from '../state.js';
import {
  clientModelLabel,
  enabledAiResources,
  isAiResourceReady,
  isNormalStrategy,
  normalizeClientModel,
  orderByModelIds,
  weightedOrder,
} from './candidates-common.js';

export function resourceModelType(resource) {
  const ai = resource?.ai || {};
  return ai.modelType ? normalizeAiModelType(ai.modelType) : inferAiModelType(ai);
}

const NONCHAT_ENTRIES = {
  embeddings: { modelTypes: ['embedding'], endpointType: 'embeddings', label: '向量' },
  rerank: { modelTypes: ['rerank'], endpointType: 'jina-rerank', label: '重排' },
  tts: {
    modelTypes: ['tts'],
    endpointType: 'audio-speech',
    endpointTypes: ['audio-speech'],
    label: 'TTS',
  },
  asr: { modelTypes: ['asr'], endpointType: 'audio-transcription', label: 'ASR' },
  image: { modelTypes: ['image'], endpointType: 'image-generation', label: '图像' },
  video: { modelTypes: ['video'], endpointType: 'openai-video', label: '视频' },
  moderation: { modelTypes: ['moderation'], endpointType: 'moderation', label: '审核' },
};

/** 按优先级选择资源上的端点；TTS 同时接受 OpenAI 与火山 V3。 */
export function findEndpointByTypes(ai, endpointTypes) {
  for (const type of endpointTypes || []) {
    const endpoint = findAiEndpoint(ai, type);
    if (endpoint) return endpoint;
  }
  return null;
}

export function nonChatTypeLabel(entry) {
  return entry.modelTypes.map((type) => aiModelTypeInfo(type)?.short || type).join('/');
}

function acceptedEndpointTypesOf(endpointType, endpointTypes) {
  return (
    Array.isArray(endpointTypes) && endpointTypes.length ? endpointTypes : [endpointType]
  ).filter(Boolean);
}

function compatibleNonChatPool(aggregate, { modelTypes, entryLabel, acceptedEndpointTypes }) {
  const pool = orderByModelIds(aggregate, enabledAiResources(aggregate));
  const typeMatches = (resource) => modelTypes.includes(resourceModelType(resource));
  const endpointMatches = (resource) =>
    Boolean(findEndpointByTypes(resource.ai, acceptedEndpointTypes));
  const compatible = pool.filter(
    (resource) => resource.enabled && typeMatches(resource) && endpointMatches(resource),
  );
  if (!compatible.length) {
    throw new HttpError(404, `该聚合未配置${entryLabel}模型`);
  }
  return { pool, compatible, typeMatches, endpointMatches };
}

function normalNonChatCandidates(
  aggregate,
  pool,
  { model, modelTypes, entryLabel, acceptedEndpointTypes, typeMatches, endpointMatches },
) {
  const requested = normalizeClientModel(model);
  if (!requested) {
    throw new HttpError(400, 'model 必须是非空字符串', { error: { param: 'model' } });
  }
  const named = pool.filter((resource) => String(resource?.ai?.model || '').trim() === requested);
  if (!named.length) {
    throw new HttpError(404, `模型「${clientModelLabel(requested)}」不在该聚合的模型池中`, {
      error: { code: 'model_not_found' },
    });
  }
  const typed = named.filter(typeMatches);
  if (!typed.length) {
    throw new HttpError(
      400,
      `模型「${clientModelLabel(requested)}」不是${entryLabel}模型，该入口只接受 ${nonChatTypeLabel(
        {
          modelTypes,
          endpointTypes: acceptedEndpointTypes,
          label: entryLabel,
        },
      )} 类型`,
    );
  }
  const endpointReady = typed.filter(endpointMatches);
  if (!endpointReady.length) {
    throw new HttpError(
      400,
      `模型「${clientModelLabel(requested)}」未配置${entryLabel}端点（${acceptedEndpointTypes.join(' / ')}）`,
    );
  }
  const eligible = endpointReady.filter(
    (resource) => resource.enabled && isAiResourceReady(resource),
  );
  if (!eligible.length) {
    throw new HttpError(503, `模型「${clientModelLabel(requested)}」当前没有可用上游`);
  }
  const now = Date.now();
  return [
    ...eligible.filter((resource) => getCooldownUntil(resource.id) <= now),
    ...eligible.filter((resource) => getCooldownUntil(resource.id) > now),
  ];
}

function weightedNonChatCandidates(aggregate, ready) {
  const now = Date.now();
  return [
    ...weightedOrder(
      ready.filter((resource) => getCooldownUntil(resource.id) <= now),
      aggregate,
    ),
    ...weightedOrder(
      ready.filter((resource) => getCooldownUntil(resource.id) > now),
      aggregate,
    ),
  ];
}

/**
 * 非对话模型解析：normal 严格按客户端 model 匹配；first / weighted 忽略 model，
 * 只在聚合 modelIds 内按类型与端点兼容性选择。停用、无 Key、冷却语义与对话一致。
 */
export function resolveNonChatCandidates(
  aggregate,
  { model, modelTypes, endpointType, endpointTypes, entryLabel = '该入口' } = {},
) {
  const acceptedEndpointTypes = acceptedEndpointTypesOf(endpointType, endpointTypes);
  const poolInfo = compatibleNonChatPool(aggregate, {
    modelTypes,
    entryLabel,
    acceptedEndpointTypes,
  });
  if (isNormalStrategy(aggregate)) {
    return normalNonChatCandidates(aggregate, poolInfo.pool, {
      model,
      modelTypes,
      entryLabel,
      acceptedEndpointTypes,
      typeMatches: poolInfo.typeMatches,
      endpointMatches: poolInfo.endpointMatches,
    });
  }
  const ready = poolInfo.compatible.filter(isAiResourceReady);
  if (!ready.length) {
    throw new HttpError(503, '所选 AI 模型均未配置 API Key');
  }
  if (aggregate?.config?.strategy === 'first') return ready;
  return weightedNonChatCandidates(aggregate, ready);
}

export { NONCHAT_ENTRIES };
