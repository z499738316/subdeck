import { aggregateSecretKey, resourceSecretKey, stripAccessToken } from '../secret-vault';
import type {
  AggregateListResponse,
  AggregateResponse,
  ResourceListResponse,
  ResourceResponse,
} from '../api-types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeResource<T extends Record<string, unknown>>(value: T): T {
  const token = value.accessToken;
  const sanitized = stripAccessToken(value, resourceSecretKey(String(value.id))) as Record<
    string,
    unknown
  >;
  // 资源响应与非 profile 聚合同口径：只把“已设置访问密钥”写成非敏感布尔，
  // 明文 token 仍只进 secretVault。字段缺失表示状态未知，保留缓存对象现状；
  // 显式空串表示服务端已清除（stripAccessToken 已删 vault），标记为 false。
  if (typeof token !== 'string') return sanitized as T;
  const stats = isRecord(sanitized.stats) ? sanitized.stats : {};
  return { ...sanitized, stats: { ...stats, hasAccessToken: token !== '' } } as unknown as T;
}

function sanitizeAggregate<T extends Record<string, unknown>>(value: T): T {
  const hadToken = typeof value.accessToken === 'string' && value.accessToken !== '';
  const sanitized = stripAccessToken(value, aggregateSecretKey(String(value.id))) as Record<
    string,
    unknown
  >;
  if (!hadToken) return sanitized as T;
  // 后端只给 profile 下发 stats.hasAccessToken。非 profile 聚合本次响应带非空
  // accessToken 时，把“已设置”这一非敏感布尔写进缓存对象；路由往返命中
  // Query 缓存、secretVault 已因离开页面被清空时，卡片/编辑器/统计仍能识别。
  // 明文 token 仍然只进 secretVault，不进入 Query 缓存。
  const stats = isRecord(sanitized.stats) ? sanitized.stats : {};
  return { ...sanitized, stats: { ...stats, hasAccessToken: true } } as unknown as T;
}

export function sanitizeResourceResponse(response: ResourceResponse): ResourceResponse {
  const raw = response.resource as unknown as Record<string, unknown>;
  return {
    ...response,
    resource: sanitizeResource(raw) as unknown as ResourceResponse['resource'],
  };
}

export function sanitizeResourceList(response: ResourceListResponse): ResourceListResponse {
  return {
    ...response,
    items: response.items.map(
      (item) =>
        sanitizeResource(
          item as unknown as Record<string, unknown>,
        ) as unknown as ResourceListResponse['items'][number],
    ),
  };
}

export function sanitizeAggregateResponse(response: AggregateResponse): AggregateResponse {
  const raw = response.aggregate as unknown as Record<string, unknown>;
  return {
    ...response,
    aggregate: sanitizeAggregate(raw) as unknown as AggregateResponse['aggregate'],
  };
}

export function sanitizeAggregateList(response: AggregateListResponse): AggregateListResponse {
  return {
    ...response,
    items: response.items.map(
      (item) =>
        sanitizeAggregate(
          item as unknown as Record<string, unknown>,
        ) as unknown as AggregateListResponse['items'][number],
    ),
  };
}
