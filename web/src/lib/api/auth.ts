import type {
  AuthLoginResponse,
  AuthUserResponse,
  LoginTwoFactorResponse,
  MeResponse,
} from '../contracts/generated';
import { request } from './client';

/** 登录/初始化/退出/会话；auth 三端点在 401 时不触发全局跳转。 */
export const authApi = {
  me: (signal?: AbortSignal) => request<MeResponse>('authMe', { signal, skipAuthHandler: true }),
  setup: (username: string, password: string) =>
    request<AuthUserResponse>('authSetup', {
      method: 'POST',
      body: { username, password },
      skipAuthHandler: true,
    }),
  login: (username: string, password: string) =>
    request<AuthLoginResponse>('authLogin', {
      method: 'POST',
      body: { username, password },
      skipAuthHandler: true,
    }),
  loginTwoFactor: (challenge: string, code: string) =>
    request<LoginTwoFactorResponse>('authLoginTwoFactor', {
      method: 'POST',
      body: { challenge, code },
      skipAuthHandler: true,
    }),
  logout: () => request<void>('authLogout', { method: 'POST' }),
};
