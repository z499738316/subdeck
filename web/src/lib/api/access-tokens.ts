import type {
  PatTokenCreateRequest,
  PatTokenCreateResponse,
  PatTokenListResponse,
} from '../contracts/generated';
import { request } from './client';

/** 访问令牌管理：列表固定掩码；完整令牌只在创建响应出现一次。 */
export const accessTokensApi = {
  accessTokens: (signal?: AbortSignal) =>
    request<PatTokenListResponse>('accessTokensList', { signal }),
  createAccessToken: (input: PatTokenCreateRequest) =>
    request<PatTokenCreateResponse>('accessTokensCreate', { method: 'POST', body: input }),
  revokeAccessToken: (id: number | string) =>
    request<void>('accessTokensRevoke', { method: 'DELETE', params: { id } }),
  purgeAccessToken: (id: number | string) =>
    request<void>('accessTokensPurge', { method: 'POST', params: { id } }),
};
