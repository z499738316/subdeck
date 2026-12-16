import type {
  AiModelFetchRequest,
  AiModelFetchResponse,
  AiModelTestRequest,
  AiModelTestResponse,
  AiUsageResponse,
  ResourceAvailabilityResponse,
  ResourceDetailResponse,
  ResourceImportResponse,
  ResourceListResponse,
  ResourceMutationResponse,
  ResourceRestoreResponse,
  ResourceRuleFormatQuery,
  ResourceSyncResponse,
  ResourceTvboxPreviewResponse,
  ResourceTvboxTemplates,
  ResourceTvboxUpdateResponse,
  ResourceUpstreamKeyCreate,
  ResourceUpstreamKeyListResponse,
  ResourceUpstreamKeyOrder,
  ResourceUpstreamKeyResponse,
  ResourceUpstreamKeyTestResponse,
  ResourceUpstreamKeyUpdate,
  ResourceValidationResponse,
  ResourceVersionDiffResponse,
  ResourceVersionListResponse,
  RuleFormatPreviewResponse,
} from '../contracts/generated';
import { request } from './client';

type Body = Record<string, unknown>;
type Id = number | string;

function ifMatch(revision?: number | null): string | null {
  return typeof revision === 'number' && Number.isFinite(revision) && revision >= 1
    ? `"rev-${Math.trunc(revision)}"`
    : null;
}

/** 资源域：列表/CRUD/导入/校验/版本/可用性/AI 密钥与上游密钥/TVBox 模板。 */
export const resourcesApi = {
  resources: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<ResourceListResponse>('resourcesList', {
      query: {
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
        kind: params.kind as
          'rules' | 'tvbox_json' | 'legado_book_source' | 'opml' | 'raw' | 'ai_model' | undefined,
        ruleType: params.ruleType as 'proxy' | 'replace' | 'toc' | undefined,
        enabled: params.enabled as 'all' | 'on' | 'off' | undefined,
        model: params.model as
          | 'chat'
          | 'embedding'
          | 'rerank'
          | 'tts'
          | 'asr'
          | 'image'
          | 'video'
          | 'moderation'
          | undefined,
        q: params.q as string | undefined,
      },
      signal,
    }),
  validateResources: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<ResourceValidationResponse>('resourcesValidation', {
      query: {
        page: params.page as number | undefined,
        pageSize: (params.pageSize as number | undefined) ?? 50,
        q: params.q as string | undefined,
      },
      signal,
    }),
  resource: (id: Id, signal?: AbortSignal) =>
    request<ResourceDetailResponse>('resourcesGet', { params: { id }, signal }),
  availability: (id: Id, params: Record<string, unknown> = {}) =>
    request<ResourceAvailabilityResponse>('resourcesAvailability', {
      params: { id },
      query: {
        range: params.range as string | undefined,
        tzMinutes: params.tzMinutes as number | undefined,
        model: params.model as string | undefined,
      },
    }),
  createResource: (input: Body) =>
    request<ResourceMutationResponse>('resourcesCreate', { method: 'POST', body: input }),
  importResource: (input: Body) =>
    request<ResourceImportResponse>('resourcesImport', { method: 'POST', body: input }),
  updateResource: (id: Id, input: Body, revision?: number | null) =>
    request<ResourceMutationResponse>('resourcesUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  deleteResource: (id: Id, revision?: number | null) =>
    request<void>('resourcesDelete', {
      method: 'DELETE',
      params: { id },
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  duplicateResource: (id: Id) =>
    request<ResourceMutationResponse>('resourcesDuplicate', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  /** 来源同步：修订号只走 If-Match（第三参），请求体保持为空。 */
  syncResource: (id: Id, input?: Body, revision?: number | null) =>
    request<ResourceSyncResponse>('resourcesSync', {
      method: 'POST',
      params: { id },
      body: input && Object.keys(input).length ? input : undefined,
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  resourceVersions: (id: Id, params: Record<string, unknown> = {}) =>
    request<ResourceVersionListResponse>('resourcesVersions', {
      params: { id },
      query: {
        page: params.page as number | undefined,
        pageSize: params.pageSize as number | undefined,
      },
    }),
  resourceVersionDiff: (id: Id, from: number, to: number) =>
    request<ResourceVersionDiffResponse>('resourcesVersionDiff', {
      params: { id },
      query: { from, to },
    }),
  restoreResourceVersion: (id: Id, versionId: number, revision?: number | null) =>
    request<ResourceRestoreResponse>('resourcesVersionRestore', {
      method: 'POST',
      params: { id, versionId },
      body: {},
      ifMatch: ifMatch(revision) ?? undefined,
    }),
  resourceUpstreamKeys: (id: Id) =>
    request<ResourceUpstreamKeyListResponse>('resourcesUpstreamKeys', { params: { id } }),
  addResourceUpstreamKey: (id: Id, input: ResourceUpstreamKeyCreate) =>
    request<ResourceUpstreamKeyResponse>('resourcesUpstreamKeyCreate', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  updateResourceUpstreamKey: (id: Id, keyId: Id, input: ResourceUpstreamKeyUpdate) =>
    request<ResourceUpstreamKeyResponse>('resourcesUpstreamKeyUpdate', {
      method: 'PUT',
      params: { id, keyId },
      body: input,
    }),
  reorderResourceUpstreamKeys: (id: Id, ids: number[]) =>
    request<ResourceUpstreamKeyListResponse>('resourcesUpstreamKeyOrder', {
      method: 'PUT',
      params: { id },
      body: { ids } satisfies ResourceUpstreamKeyOrder,
    }),
  deleteResourceUpstreamKey: (id: Id, keyId: Id) =>
    request<void>('resourcesUpstreamKeyDelete', {
      method: 'DELETE',
      params: { id, keyId },
    }),
  testResourceUpstreamKey: (id: Id, keyId: Id, input: { modelRowId?: number } = {}) =>
    request<ResourceUpstreamKeyTestResponse>('resourcesUpstreamKeyTest', {
      method: 'POST',
      params: { id, keyId },
      body: input,
    }),
  testAiResource: (input: AiModelTestRequest, signal?: AbortSignal) =>
    request<AiModelTestResponse>('aiModelTest', { method: 'POST', body: input, signal }),
  fetchAiModels: (input: AiModelFetchRequest, signal?: AbortSignal) =>
    request<AiModelFetchResponse>('aiModelFetch', { method: 'POST', body: input, signal }),
  aiUsage: (params: Record<string, unknown> = {}) =>
    request<AiUsageResponse>('aiUsage', {
      query: {
        scope: params.scope as string | undefined,
        period: params.period as string | undefined,
        page: params.page as number | undefined,
        pageSize: params.pageSize as number | undefined,
      },
    }),
  saveTvboxTemplates: (id: Id, input: ResourceTvboxTemplates = {}) =>
    request<ResourceTvboxUpdateResponse>('resourcesTvboxTemplatesUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  previewTvboxTemplates: (id: Id, input: ResourceTvboxTemplates = {}) =>
    request<ResourceTvboxPreviewResponse>('resourcesTvboxTemplatesPreview', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  ruleFormatPreview: (params: ResourceRuleFormatQuery) =>
    request<RuleFormatPreviewResponse>('resourcesRuleFormatPreview', {
      query: {
        format: params.format,
        resourceId: params.resourceId,
        aggregateId: params.aggregateId,
        strategy: params.strategy,
      },
    }),
};
