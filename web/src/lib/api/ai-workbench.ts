/**
 * AI 工作台 API 封装（批次 4）：全部经统一请求出口与契约操作 id（T18-06/T22-04），
 * 页面组件不得自行发请求。类型来自契约生成物。
 */
import type {
  AiWorkbenchCapabilityListResponse,
  AiWorkbenchConfigResponse,
  AiWorkbenchConfigUpdateRequest,
  AiWorkbenchConfigUpdateResponse,
  AiWorkbenchRolesResponse,
  AiWorkbenchCapabilityOverrideRequest,
  AiWorkbenchCapabilityOverrideResponse,
  AiWorkbenchConversationCreateRequest,
  AiWorkbenchConversationDetailResponse,
  AiWorkbenchConversationListQuery,
  AiWorkbenchConversationListResponse,
  AiWorkbenchConversationResponse,
  AiWorkbenchMessageCreateRequest,
  AiWorkbenchOutputDetailResponse,
  AiWorkbenchOutputListResponse,
  AiWorkbenchOutputReadingsResponse,
  AiWorkbenchProposalApproveRequest,
  AiWorkbenchProposalResponse,
  AiWorkbenchProposalDecideRequest,
  AiWorkbenchProposalListQuery,
  AiWorkbenchProposalListResponse,
  AiWorkbenchRunListQuery,
  AiWorkbenchRunListResponse,
  AiWorkbenchRunResponse,
  AiWorkbenchRunStopResponse,
  AiWorkbenchToolCallListQuery,
  AiWorkbenchToolCallListResponse,
  AiWorkbenchTriggerDetailResponse,
  AiWorkbenchTriggerListResponse,
} from '../contracts/generated';
import { request, type RequestOptions } from './client';

/** 批准前端超时：后端单次执行上界 20s，前端 35s（T18-04：不低于 30s，02-ui §6.7）。 */
export const PROPOSAL_APPROVE_TIMEOUT_MS = 35_000;

export const aiWorkbenchApi = {
  capabilities(options?: RequestOptions): Promise<AiWorkbenchCapabilityListResponse> {
    return request('aiWorkbenchCapabilities', options);
  },
  capabilityOverride(
    toolName: string,
    body: AiWorkbenchCapabilityOverrideRequest,
    options?: RequestOptions,
  ): Promise<AiWorkbenchCapabilityOverrideResponse> {
    return request('aiWorkbenchCapabilityOverride', {
      ...options,
      method: 'PATCH',
      params: { toolName },
      body,
    });
  },
  conversationList(
    query: AiWorkbenchConversationListQuery = {},
    options?: RequestOptions,
  ): Promise<AiWorkbenchConversationListResponse> {
    return request('aiWorkbenchConversationList', { ...options, query });
  },
  conversationCreate(
    body: AiWorkbenchConversationCreateRequest = {},
    options?: RequestOptions,
  ): Promise<AiWorkbenchConversationResponse> {
    return request('aiWorkbenchConversationCreate', { ...options, method: 'POST', body });
  },
  conversationDetail(
    id: number,
    options?: RequestOptions,
  ): Promise<AiWorkbenchConversationDetailResponse> {
    return request('aiWorkbenchConversationGet', { ...options, params: { id } });
  },
  conversationDelete(
    id: number,
    options?: RequestOptions,
  ): Promise<{ data: { deleted: boolean } }> {
    return request('aiWorkbenchConversationDelete', {
      ...options,
      method: 'DELETE',
      params: { id },
    });
  },
  messageCreate(
    id: number,
    body: AiWorkbenchMessageCreateRequest,
    options?: RequestOptions,
  ): Promise<AiWorkbenchConversationDetailResponse> {
    return request('aiWorkbenchMessageCreate', {
      ...options,
      method: 'POST',
      params: { id },
      body,
    });
  },
  runList(
    query: AiWorkbenchRunListQuery = {},
    options?: RequestOptions,
  ): Promise<AiWorkbenchRunListResponse> {
    return request('aiWorkbenchRunList', { ...options, query });
  },
  runDetail(id: number, options?: RequestOptions): Promise<AiWorkbenchRunResponse> {
    return request('aiWorkbenchRunGet', { ...options, params: { id } });
  },
  toolCalls(
    id: number,
    query: AiWorkbenchToolCallListQuery = {},
    options?: RequestOptions,
  ): Promise<AiWorkbenchToolCallListResponse> {
    return request('aiWorkbenchToolCallList', { ...options, params: { id }, query });
  },
  runStop(id: number, options?: RequestOptions): Promise<AiWorkbenchRunStopResponse> {
    return request('aiWorkbenchRunStop', { ...options, method: 'POST', params: { id } });
  },
  proposalList(
    query: AiWorkbenchProposalListQuery = {},
    options?: RequestOptions,
  ): Promise<AiWorkbenchProposalListResponse> {
    return request('aiWorkbenchProposalList', { ...options, query });
  },
  proposalGet(id: number, options?: RequestOptions): Promise<AiWorkbenchProposalResponse> {
    return request('aiWorkbenchProposalGet', { ...options, params: { id } });
  },
  /** 批准：超时 35s，mutation 不自动重试（调用方用 useMutation 默认不重试）。 */
  proposalApprove(
    id: number,
    body: AiWorkbenchProposalApproveRequest,
    options?: RequestOptions,
  ): Promise<AiWorkbenchProposalResponse> {
    return request('aiWorkbenchProposalApprove', {
      ...options,
      method: 'POST',
      params: { id },
      body,
      timeoutMs: options?.timeoutMs ?? PROPOSAL_APPROVE_TIMEOUT_MS,
    });
  },
  proposalReject(
    id: number,
    body: AiWorkbenchProposalDecideRequest,
    options?: RequestOptions,
  ): Promise<AiWorkbenchProposalResponse> {
    return request('aiWorkbenchProposalReject', {
      ...options,
      method: 'POST',
      params: { id },
      body,
    });
  },
  proposalCancel(
    id: number,
    body: AiWorkbenchProposalDecideRequest,
    options?: RequestOptions,
  ): Promise<AiWorkbenchProposalResponse> {
    return request('aiWorkbenchProposalCancel', {
      ...options,
      method: 'POST',
      params: { id },
      body,
    });
  },
  /** 触发器只读列表 / 详情（批次 3，端点 17/18；Cookie-only）。 */
  triggerList(options?: RequestOptions): Promise<AiWorkbenchTriggerListResponse> {
    return request('aiWorkbenchTriggerList', options);
  },
  triggerGet(id: number, options?: RequestOptions): Promise<AiWorkbenchTriggerDetailResponse> {
    return request('aiWorkbenchTriggerGet', { ...options, params: { id } });
  },
  /** 产出只读列表 / 详情 / 看板读数（Phase 3 批 3，端点 19/20/21；全部 GET、Cookie-only）。 */
  outputList(options?: RequestOptions): Promise<AiWorkbenchOutputListResponse> {
    return request('aiWorkbenchOutputList', options);
  },
  outputGet(id: number, options?: RequestOptions): Promise<AiWorkbenchOutputDetailResponse> {
    return request('aiWorkbenchOutputGet', { ...options, params: { id } });
  },
  outputReadings(id: number, options?: RequestOptions): Promise<AiWorkbenchOutputReadingsResponse> {
    return request('aiWorkbenchOutputReadings', { ...options, params: { id } });
  },
};

/** 设置页「AI 工作台」分区：配置读写 / 连通测试 / 角色名单（批次 4 返工 M-1/M-2：全部走契约操作 id 类型）。 */
export const aiWorkbenchConfigApi = {
  get(options?: RequestOptions): Promise<AiWorkbenchConfigResponse> {
    return request('aiWorkbenchConfigGet', options);
  },
  update(
    body: AiWorkbenchConfigUpdateRequest,
    options?: RequestOptions,
  ): Promise<AiWorkbenchConfigUpdateResponse> {
    return request('aiWorkbenchConfigUpdate', { ...options, method: 'PUT', body });
  },
  test(options?: RequestOptions): Promise<{ data: { model: string; latencyMs: number } }> {
    return request('aiWorkbenchConfigTest', { ...options, method: 'POST' });
  },
  roles(options?: RequestOptions): Promise<AiWorkbenchRolesResponse> {
    return request('aiWorkbenchRoleList', options);
  },
};
