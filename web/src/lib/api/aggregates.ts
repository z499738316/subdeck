import type {
  AggregateDetailResponse,
  AggregateDiffResponse,
  AggregateKeyCreate,
  AggregateKeyEnabledUpdate,
  AggregateKeyLinkResponse,
  AggregateKeyRotate,
  AggregateKeysResponse,
  AggregateKeySecretResponse,
  AggregateKeyUpdate,
  AggregateKeyUpdateResponse,
  AggregateLinkRequest,
  AggregateLinkResponse,
  AggregateListResponse,
  AggregateMutationResponse,
  AggregatePrepareLinksResponse,
  AggregateSpeedtestTriggerResponse,
  AggregateSpeedtestViewResponse,
  AggregateSpeedtestRetestResponse,
  AggregateSpeedtestHistoryResponse,
  AggregatePreviewResponse,
  AggregateProfilePreviewResponse,
  AggregateRestoreResponse,
  AggregateStateResponse,
  AggregateVersionDetailResponse,
  AggregateVersionListResponse,
  SubscriptionDetail,
  SubscriptionLinkRequest,
  SubscriptionLinkResponse,
  SubscriptionListResponse,
  SubscriptionMutationResponse,
  SubscriptionOverview,
  SubscriptionPreviewResponse,
} from '../contracts/generated';
import type { FileResult } from './client';
import { request, requestFile, requestWithHeaders } from './client';

type Body = Record<string, unknown>;
type Id = number | string;

/**
 * 订阅 CRUD 详情运行时为 `{data: SubscriptionDetail}`；OpenAPI 的
 * `SubscriptionDetailResponse` 名称被 B3c 体检详情占用（已知契约缺陷，B7 前修正），
 * 这里用生成类型 `SubscriptionDetail` 组合单字段包裹，不复制契约字段。
 */
export interface SubscriptionDetailEnvelope {
  data: SubscriptionDetail;
}

/**
 * 订阅引擎概览（`GET /subscriptions/overview`）运行时为 `{data: SubscriptionOverview}`；
 * 同名 `SubscriptionOverviewResponse` 被 B3c 体检概览占用（已知契约缺陷，B7 前修正）。
 */
export interface SubscriptionEngineEnvelope {
  data: SubscriptionOverview;
}

function ifMatch(revision?: number | null): string | null {
  return typeof revision === 'number' && Number.isFinite(revision) && revision >= 1
    ? `"rev-${Math.trunc(revision)}"`
    : null;
}

/** 通用聚合域：列表/CRUD/预览/版本/链接/启停/缓存；不再下发或拼接 accessToken。 */
export const aggregatesApi = {
  aggregates: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<AggregateListResponse>('aggregatesList', {
      query: {
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
        kind: params.kind as
          'substore' | 'rules' | 'tvbox' | 'ai' | 'book_source' | 'profile' | 'file' | undefined,
        enabled: params.enabled as 'all' | 'on' | 'off' | undefined,
        q: params.q as string | undefined,
      },
      signal,
    }),
  aggregate: (id: Id, signal?: AbortSignal) =>
    request<AggregateDetailResponse>('aggregateGet', { params: { id }, signal }),
  createAggregate: (input: Body) =>
    request<AggregateMutationResponse>('aggregatesCreate', { method: 'POST', body: input }),
  updateAggregate: (id: Id, input: Body, revision?: number | null) =>
    request<AggregateMutationResponse>('aggregateUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  setAggregateEnabled: (id: Id, enabled: boolean, revision?: number | null) =>
    request<AggregateStateResponse>('aggregateSetEnabled', {
      method: 'PUT',
      params: { id },
      body: { enabled },
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  deleteAggregate: (id: Id, revision?: number | null) =>
    request<void>('aggregateDelete', {
      method: 'DELETE',
      params: { id },
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  clearAggregateContentCache: (id: Id) =>
    request<void>('aggregateClearContentCache', { method: 'DELETE', params: { id } }),
  speedtestTrigger: (id: Id) =>
    request<AggregateSpeedtestTriggerResponse>('aggregateSpeedtestTrigger', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  speedtestView: (id: Id, signal?: AbortSignal) =>
    request<AggregateSpeedtestViewResponse>('aggregateSpeedtestView', { params: { id }, signal }),
  speedtestRetest: (id: Id, name: string) =>
    request<AggregateSpeedtestRetestResponse>('aggregateSpeedtestRetest', {
      method: 'POST',
      params: { id },
      body: { name },
    }),
  speedtestHistory: (id: Id, name: string, signal?: AbortSignal) =>
    request<AggregateSpeedtestHistoryResponse>('aggregateSpeedtestHistory', {
      params: { id },
      query: { name },
      signal,
    }),
  previewAggregate: (input: Body) =>
    request<AggregatePreviewResponse>('aggregatesPreview', { method: 'POST', body: input }),
  aggregateProfilePreview: (id: Id) =>
    request<AggregateProfilePreviewResponse>('aggregateProfilePreview', { params: { id } }),
  aggregateVersions: (id: Id, params: Record<string, unknown> = {}) =>
    request<AggregateVersionListResponse>('aggregateVersionsList', {
      params: { id },
      query: {
        page: params.page as number | undefined,
        pageSize: params.pageSize as number | undefined,
      },
    }),
  aggregateVersion: (id: Id, versionId: Id) =>
    request<AggregateVersionDetailResponse>('aggregateVersionGet', {
      params: { id, versionId },
    }),
  aggregateVersionDiff: (id: Id, from?: number, to?: number) =>
    request<AggregateDiffResponse>('aggregateVersionDiff', {
      params: { id },
      query: { from, to },
    }),
  restoreAggregateVersion: (id: Id, versionId: Id, revision?: number | null) =>
    request<AggregateRestoreResponse>('aggregateVersionRestore', {
      method: 'POST',
      params: { id, versionId },
      body: {},
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  aggregateKeys: (id: Id, signal?: AbortSignal) =>
    request<AggregateKeysResponse>('aggregateKeysList', { params: { id }, signal }),
  createAggregateKey: (id: Id, input: AggregateKeyCreate) =>
    request<AggregateKeySecretResponse>('aggregateKeyCreate', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  updateAggregateKey: (id: Id, keyId: Id, input: AggregateKeyUpdate) =>
    request<AggregateKeyUpdateResponse>('aggregateKeyUpdate', {
      method: 'PATCH',
      params: { id, keyId },
      body: input,
    }),
  setAggregateKeyEnabled: (id: Id, keyId: Id, enabled: boolean) =>
    request<AggregateKeyUpdateResponse>('aggregateKeySetEnabled', {
      method: 'PATCH',
      params: { id, keyId },
      body: { enabled } satisfies AggregateKeyEnabledUpdate,
    }),
  rotateAggregateKey: (id: Id, keyId: Id, input: AggregateKeyRotate = {}) =>
    request<AggregateKeySecretResponse>('aggregateKeyRotate', {
      method: 'POST',
      params: { id, keyId },
      body: input,
    }),
  deleteAggregateKey: (id: Id, keyId: Id) =>
    request<void>('aggregateKeyDelete', { method: 'DELETE', params: { id, keyId } }),
  copyAggregateKeyLink: (id: Id, keyId: Id, input: AggregateLinkRequest = {}) =>
    request<AggregateKeyLinkResponse>('aggregateKeyLink', {
      method: 'POST',
      params: { id, keyId },
      body: input,
    }),
  aggregateLink: (id: Id, input: AggregateLinkRequest = {}) =>
    request<AggregateLinkResponse>('aggregateLink', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  prepareAggregateLinks: (id: Id) =>
    request<AggregatePrepareLinksResponse>('aggregatePrepareLinks', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  downloadAggregateProfile: (id: Id, fallbackName = 'profile.yaml'): Promise<FileResult> =>
    requestFile('aggregateProfileDownload', { params: { id } }, fallbackName),

  /** 订阅概览（原 /substore/overview 的 3.0 契约）。 */
  substoreOverview: (signal?: AbortSignal) =>
    request<SubscriptionEngineEnvelope>('subscriptionsOverview', { signal }),
  subscriptions: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<SubscriptionListResponse>('subscriptionsList', {
      query: {
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
        q: params.q as string | undefined,
      },
      signal,
    }),
  subscription: (id: string, signal?: AbortSignal) =>
    request<SubscriptionDetailEnvelope>('subscriptionsGet', { params: { id }, signal }),
  createSubscription: (input: Body) =>
    request<SubscriptionMutationResponse>('subscriptionsCreate', { method: 'POST', body: input }),
  updateSubscription: (id: string, input: Body) =>
    request<SubscriptionMutationResponse>('subscriptionsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  deleteSubscription: async (id: string): Promise<{ engineSyncPending: boolean }> => {
    const result = await requestWithHeaders<void>('subscriptionsDelete', {
      method: 'DELETE',
      params: { id },
    });
    return {
      engineSyncPending: result.headers.get('x-subdeck-engine-sync') === 'pending',
    };
  },
  setSubscriptionEnabled: (id: string, enabled: boolean) =>
    request<SubscriptionMutationResponse>('subscriptionsSetEnabled', {
      method: 'PUT',
      params: { id },
      body: { enabled },
    }),
  previewSubscription: (input: Body) =>
    request<SubscriptionPreviewResponse>('subscriptionsPreview', { method: 'POST', body: input }),
  subscriptionLink: (id: string, input: SubscriptionLinkRequest = {}) =>
    request<SubscriptionLinkResponse>('subscriptionsCreateLink', {
      method: 'POST',
      params: { id },
      body: input,
    }),
};
