import { isRecord } from '@/lib/utils';
import { aggregateSecretKey, stripAccessToken } from '../secret-vault';
import type { AggregateListResponse, AggregateResponse } from '../api-types';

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
