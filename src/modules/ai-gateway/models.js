import {
  aiModelTypeInfo,
  aiSceneAcceptsModelType,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiModelType,
  normalizeAiScene,
} from '../../shared/ai/protocol/index.js';
import { hasEnabledExtraKeys } from './upstream-keys.js';
import { sendAnthropicError } from './errors.js';
import { enabledAiResources, modelWeightOf, resourceEndpointTypes } from './routing/candidates.js';

export function listAiAggregateModels(aggregate) {
  // 只暴露客户端需要的信息；上游接口地址与描述不通过公开网关信息接口下发。
  // weight 是有效权重（1–100 整数，缺省 10），不是密钥，可明文展示。
  return enabledAiResources(aggregate).map((resource) => {
    const modelType = resource.ai?.modelType
      ? normalizeAiModelType(resource.ai.modelType)
      : inferAiModelType(resource.ai);
    return {
      id: resource.id,
      name: resource.name,
      model: resource.ai?.model || '',
      protocol: resource.ai?.protocol || 'anthropic',
      endpointTypes: resourceEndpointTypes(resource.ai),
      modelType,
      capabilities: Array.isArray(resource.ai?.capabilities)
        ? resource.ai.capabilities.filter((item) => typeof item === 'string')
        : [],
      pricingUnit:
        resource.ai?.pricing?.unit || aiModelTypeInfo(modelType)?.defaultPricingUnit || 'tokens',
      enabled: Boolean(resource.enabled),
      hasKey:
        Boolean(resource.ai?.hasKey) ||
        (resource.kind === 'ai_model' && hasEnabledExtraKeys(resource.id)),
      auth: normalizeAiAuthMode(resource.ai?.auth),
      weight: modelWeightOf(aggregate, resource.id),
    };
  });
}

/**
 * 网关模型列表：启用、已配置 Key，按上游模型名去重。
 * 同名模型的不同资源会合并 supported_endpoint_types，与 new-api 的模型
 * 列表语义一致：客户端据它判断该模型支持哪些入站端点。
 */
export function gatewayModelList(aggregate) {
  const scene = normalizeAiScene(aggregate?.config?.scene);
  const models = listAiAggregateModels(aggregate).filter(
    (item) =>
      item.enabled &&
      (item.hasKey || item.auth === 'none') &&
      // 场景外模型不出现在 /v1/models；旧聚合默认 chat，行为与 1.32.2 一致。
      aiSceneAcceptsModelType(scene, item.modelType),
  );
  const grouped = new Map();
  for (const item of models) {
    if (!item.model) continue;
    const types = item.endpointTypes?.length ? item.endpointTypes : [item.protocol];
    const existing = grouped.get(item.model);
    if (existing) {
      for (const type of types) {
        if (!existing.endpointTypes.includes(type)) existing.endpointTypes.push(type);
      }
      // 同名模型的端点合并行为不变；类型取首个，能力取并集。
      for (const capability of item.capabilities || []) {
        if (!existing.capabilities.includes(capability)) {
          existing.capabilities.push(capability);
        }
      }
      continue;
    }
    grouped.set(item.model, {
      id: item.model,
      displayName: item.name,
      endpointTypes: [...new Set(types)],
      modelType: item.modelType,
      capabilities: [...new Set(item.capabilities || [])],
    });
  }
  return [...grouped.values()].map((item) => ({
    type: 'model',
    object: 'model',
    id: item.id,
    display_name: item.displayName,
    created_at: '1970-01-01T00:00:00Z',
    created: 0,
    owned_by: 'sub-deck',
    supported_endpoint_types: item.endpointTypes,
    model_type: item.modelType,
    capabilities: item.capabilities,
  }));
}

export function sendModels(res, aggregate) {
  const data = gatewayModelList(aggregate);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(
    JSON.stringify({
      object: 'list',
      data,
      has_more: false,
      first_id: data[0]?.id ?? null,
      last_id: data[data.length - 1]?.id ?? null,
    }),
  );
}

/** 处理 GET /cc/<slug>/v1/models/{id}，与列表共用同一份过滤与字段。 */
export function sendModel(res, aggregate, rawModelId) {
  let modelId;
  try {
    modelId = decodeURIComponent(String(rawModelId || ''));
  } catch {
    sendAnthropicError(res, 400, '模型 ID 不合法');
    return;
  }
  const model = gatewayModelList(aggregate).find((item) => item.id === modelId);
  if (!model) {
    sendAnthropicError(res, 404, '模型不存在');
    return;
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(model));
}

/** 网关信息入口：按场景给出可公开访问的入口键名，路径统一挂在 /cc/<slug> 下。 */
const GATEWAY_SCENE_ENDPOINTS = {
  chat: [
    ['messages', '/v1/messages'],
    ['chat_completions', '/v1/chat/completions'],
    ['responses', '/v1/responses'],
    ['responses_compact', '/v1/responses/compact'],
    ['count_tokens', '/v1/messages/count_tokens'],
  ],
  embedding: [['embeddings', '/v1/embeddings']],
  rerank: [['rerank', '/v1/rerank']],
  speech: [
    ['audio_speech', '/v1/audio/speech'],
    ['audio_transcriptions', '/v1/audio/transcriptions'],
  ],
  image: [['images', '/v1/images/generations']],
  video: [['videos', '/v1/videos']],
  moderation: [['moderations', '/v1/moderations']],
};

export function sendGatewayInfo(res, aggregate) {
  const models = listAiAggregateModels(aggregate);
  const scene = normalizeAiScene(aggregate?.config?.scene);
  // 对外暴露三种策略：first / normal 原样返回，其余一律视为 weighted。
  const strategy =
    aggregate?.config?.strategy === 'first'
      ? 'first'
      : aggregate?.config?.strategy === 'normal'
        ? 'normal'
        : 'weighted';
  const endpoints = {};
  for (const [key, path] of GATEWAY_SCENE_ENDPOINTS[scene] || GATEWAY_SCENE_ENDPOINTS.chat) {
    endpoints[key] = `/cc/${aggregate.slug}${path}`;
  }
  // /v1/models 对所有场景都可用，保持在入口列表最后。
  endpoints.models = `/cc/${aggregate.slug}/v1/models`;
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(
    JSON.stringify(
      {
        name: aggregate.name,
        slug: aggregate.slug,
        kind: 'ai',
        scene,
        strategy,
        failover: aggregate.config?.failover !== false,
        enabled: Boolean(aggregate.enabled),
        endpoints,
        inbound_protocols:
          scene === 'chat' ? ['anthropic', 'openai', 'openai-responses'] : ['openai'],
        models,
        auth: '在请求头中提供 x-api-key、Authorization: Bearer <token> 或 X-Access-Token',
      },
      null,
      2,
    ),
  );
}
