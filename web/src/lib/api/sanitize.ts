import { aggregateSecretKey, resourceSecretKey, stripAccessToken } from '../secret-vault';
import type {
  AggregateListResponse,
  AggregateResponse,
  ResourceListResponse,
  ResourceResponse,
} from '../api-types';

function sanitizeResource<T extends Record<string, unknown>>(value: T): T {
  return stripAccessToken(value, resourceSecretKey(String(value.id))) as T;
}

function sanitizeAggregate<T extends Record<string, unknown>>(value: T): T {
  return stripAccessToken(value, aggregateSecretKey(String(value.id))) as T;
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
