/*
 * 此文件由 contracts/openapi.json 自动生成，请勿手动修改。
 * 重新生成：npm run contract:generate
 */

export interface SetupRequest {
  username: string;
  password: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface AuthUserResponse {
  data: { user: { username: string } };
}

export interface MeResponse {
  data: { initialized: boolean; authenticated: boolean; username: string | null; version: string };
}

export interface ApiError {
  error: {
    code: string;
    message: string;
    fieldErrors: Array<FieldError>;
    requestId: string;
    details?: { parameter?: string };
  };
}

export interface FieldError {
  path: string;
  message: string;
}
