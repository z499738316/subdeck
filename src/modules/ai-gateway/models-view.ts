import { normalizeAiAuthMode } from '../../shared/ai/protocol/index.js';
import { aiBillingScopeForRow } from '../../shared/ai/models.js';
import { resolveAggregateTargets, resolveTargetRow } from '../../shared/ai/aggregate-targets.js';
import { isPlainObject } from '../../shared/object.js';
import { sendAnthropicError } from './errors.js';
import type { AiModelResource, AiModelRow } from '../../types/ai.js';

/*
 * 模型列表/信息纯视图（B5a）：资源查找与“是否有启用密钥”由调用方注入，
 * 本文件不 import db/upstream-keys。
 */

/** 聚合视图：b5a 网关运行时传入的只读字段子集。 */
interface AggregateView {
  config?: unknown;
  slug?: string;
  name?: string;
  enabled?: unknown;
}

/** 资源视图：lookupResource 注入值在网关内实际读取的字段。 */
interface ResourceView {
  kind?: unknown;
  id?: unknown;
  ai?: AiModelResource;
  name?: unknown;
  enabled?: unknown;
}

type LookupResource = (id: number) => unknown;
type HasEnabledKey = (resourceId: unknown) => unknown;
type AggregateTarget = ReturnType<typeof resolveAggregateTargets>['targets'][number];

interface ResolvedTargetEntry {
  target: AggregateTarget;
  resource: ResourceView;
  row: AiModelRow;
  mode: string;
}

/** 目标视角内部模型项（编辑/预览/测试用）。 */
interface AggregateModelView {
  id: unknown;
  name: unknown;
  protocol: unknown;
  enabled: boolean;
  hasKey: boolean;
  auth: string;
  priority: number;
  weight: number;
  targetType: string;
  model: string;
  endpointTypes: string[];
  modelType: string;
  capabilities: string[];
  pricingUnit: string;
}

/** /v1/models 公开模型项。 */
interface GatewayModelOutput {
  type: 'model';
  object: 'model';
  id: string;
  display_name: unknown;
  created_at: string;
  created: number;
  owned_by: string;
  supported_endpoint_types: string[];
  model_type: string;
  capabilities: string[];
}

interface ModelResponseLike {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: string): unknown;
}

/** 目标视图：逐项解析到 {resource,row}；失效目标跳过（统计接口另有计数）。 */
export function resolvedAggregateTargets(
  aggregate: AggregateView | null | undefined,
  lookupResource: LookupResource,
) {
  const resolved = resolveAggregateTargets(
    // 边界：网关运行时注入的资源查找器返回 b3b 资源视图；下游按 ResourceView 只读字段使用。
    aggregate?.config,
    lookupResource as (resourceId: number) => ResourceView | null | undefined,
  );
  const entries: ResolvedTargetEntry[] = [];
  for (const target of resolved.targets) {
    const resource = lookupResource(target.resourceId) as ResourceView | null | undefined;
    const hit = resolveTargetRow(target, resource);
    if (!hit.ok) continue;
    // hit.ok 由 resolveTargetRow 保证 resource 与 row 均已解析（与 base 解构同一对象）。
    entries.push({
      target,
      resource: resource as ResourceView,
      row: hit.row as AiModelRow,
      mode: resolved.mode,
    });
  }
  return { mode: resolved.mode, entries };
}

function endpointTypesOf(row: AiModelRow | null | undefined) {
  const endpoints = Array.isArray(row?.effectiveEndpoints) ? row.effectiveEndpoints : [];
  return [...new Set(endpoints.map((endpoint) => endpoint.type).filter(Boolean))];
}

function hasUsableKey(resource: ResourceView, hasEnabledKey: HasEnabledKey) {
  const ai = resource?.ai || {};
  return (
    normalizeAiAuthMode(ai.auth) === 'none' ||
    Boolean(ai.hasKey) ||
    (resource.kind === 'ai_model' && Boolean(hasEnabledKey(resource.id)))
  );
}

/** 目标视角的内部模型视图（编辑/预览/测试用）；不进入 /info。 */
export function listAiAggregateModels(
  aggregate: AggregateView | null | undefined,
  lookupResource: LookupResource,
  hasEnabledKey: HasEnabledKey,
) {
  const { entries } = resolvedAggregateTargets(aggregate, lookupResource);
  return entries.flatMap(({ target, resource, row }) => {
    const ai = resource.ai || {};
    const base = {
      id: resource.id,
      name: resource.name,
      protocol: ai.protocol || 'anthropic',
      enabled: Boolean(resource.enabled) && Boolean(row.enabled),
      hasKey: hasUsableKey(resource, hasEnabledKey),
      auth: normalizeAiAuthMode(ai.auth),
      priority: target.priority,
      weight: target.weight,
      targetType: row.effectiveType,
    };
    return row.mappings.map((mapping): AggregateModelView => ({
      ...base,
      model: mapping,
      endpointTypes: endpointTypesOf(row),
      modelType: row.effectiveType,
      capabilities: [],
      pricingUnit: aiBillingScopeForRow(ai, row).unit,
      enabled: base.enabled,
    }));
  });
}

interface GatewayModelItem {
  displayName: unknown;
  endpointTypes: string[];
  modelType: string;
}

/**
 * /v1/models：资源启用 + 行启用 + 有可用密钥的目标行的全部 mappings；
 * 同一 mapping 跨目标合并 supported_endpoint_types；不按入站类型过滤。
 */
export function gatewayModelList(
  aggregate: AggregateView | null | undefined,
  lookupResource: LookupResource,
  hasEnabledKey: HasEnabledKey,
) {
  const { entries } = resolvedAggregateTargets(aggregate, lookupResource);
  const grouped = new Map<string, GatewayModelItem>();
  for (const { resource, row } of entries) {
    if (!resource.enabled || !row.enabled || !row.model) continue;
    if (!hasUsableKey(resource, hasEnabledKey)) continue;
    const endpointTypes = endpointTypesOf(row);
    const types: string[] = endpointTypes.length
      ? endpointTypes
      : // 边界：协议配置值按字符串进入公开字段（与 base 的 JSON 序列化结果一致）。
        [(resource.ai?.protocol || 'anthropic') as string];
    for (const mapping of row.mappings) {
      const existing = grouped.get(mapping);
      if (existing) {
        for (const type of types) {
          if (!existing.endpointTypes.includes(type)) existing.endpointTypes.push(type);
        }
        continue;
      }
      grouped.set(mapping, {
        displayName: resource.name,
        endpointTypes: [...new Set(types)],
        modelType: row.effectiveType,
      });
    }
  }
  return [...grouped.entries()].map(([id, item]): GatewayModelOutput => ({
    type: 'model',
    object: 'model',
    id,
    display_name: item.displayName,
    created_at: '1970-01-01T00:00:00Z',
    created: 0,
    owned_by: 'sub-deck',
    supported_endpoint_types: item.endpointTypes,
    model_type: item.modelType,
    capabilities: [],
  }));
}

export function sendModels(
  res: ModelResponseLike,
  aggregate: AggregateView | null | undefined,
  lookupResource: LookupResource,
  hasEnabledKey: HasEnabledKey,
) {
  const data = gatewayModelList(aggregate, lookupResource, hasEnabledKey);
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

/** 处理 GET /ai/<slug>/v1/models/{id}，与列表共用同一份过滤与字段。 */
export function sendModel(
  res: ModelResponseLike,
  aggregate: AggregateView | null | undefined,
  rawModelId: unknown,
  lookupResource: LookupResource,
  hasEnabledKey: HasEnabledKey,
) {
  let modelId: string;
  try {
    modelId = decodeURIComponent(String(rawModelId || ''));
  } catch {
    sendAnthropicError(res, 400, '模型 ID 不合法');
    return;
  }
  const model = gatewayModelList(aggregate, lookupResource, hasEnabledKey).find(
    (item) => item.id === modelId,
  );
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

/** 按入站类型给出公开入口；一个聚合可同时暴露多类入口。 */
const GATEWAY_TYPE_ENDPOINTS: Record<string, Array<[string, string]>> = {
  chat: [
    ['messages', '/v1/messages'],
    ['chat_completions', '/v1/chat/completions'],
    ['responses', '/v1/responses'],
    ['responses_compact', '/v1/responses/compact'],
    ['count_tokens', '/v1/messages/count_tokens'],
  ],
  embedding: [['embeddings', '/v1/embeddings']],
  rerank: [['rerank', '/v1/rerank']],
  tts: [['audio_speech', '/v1/audio/speech']],
  asr: [['audio_transcriptions', '/v1/audio/transcriptions']],
  image: [['images', '/v1/images/generations']],
  video: [['videos', '/v1/videos']],
  moderation: [['moderations', '/v1/moderations']],
};
const GATEWAY_TYPE_ORDER = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
];

/**
 * /info：公开只读摘要。
 * 返回 mode/targets 对外名与类型/入口与鉴权；不返回 priority/weight/
 * 健康/冷却/内部资源 id/token；scene 不再出现在公开输出。
 */
export function sendGatewayInfo(
  res: ModelResponseLike,
  aggregate: AggregateView,
  lookupResource: LookupResource,
) {
  const { mode, entries } = resolvedAggregateTargets(aggregate, lookupResource);
  const types = new Set(entries.map(({ target }) => target.type));
  const endpoints: Record<string, string> = {};
  for (const type of GATEWAY_TYPE_ORDER) {
    if (!types.has(type)) continue;
    for (const [key, path] of GATEWAY_TYPE_ENDPOINTS[type]) {
      endpoints[key] = `/ai/${aggregate.slug}${path}`;
    }
  }
  endpoints.models = `/ai/${aggregate.slug}/v1/models`;
  const targets = entries.flatMap(({ row, target }) =>
    row.mappings.map((mapping) => ({ name: mapping, type: target.type })),
  );
  const inboundProtocols = types.has('chat')
    ? ['anthropic', 'openai', 'openai-responses']
    : ['openai'];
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
        mode,
        enabled: Boolean(aggregate.enabled),
        targets,
        endpoints,
        inbound_protocols: inboundProtocols,
        auth: '在请求头中提供 x-api-key、Authorization: Bearer <token> 或 X-Access-Token',
      },
      null,
      2,
    ),
  );
}

export { isPlainObject };
