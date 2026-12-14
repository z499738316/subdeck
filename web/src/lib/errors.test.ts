import { describe, expect, it } from 'vitest';
import { ApiError, errorTitle, fieldErrorMap } from './errors';

describe('ApiError', () => {
  it('固定字段与 kind/retryable', () => {
    const error = new ApiError({
      message: '登录已失效',
      status: 401,
      code: 'unauthorized',
      requestId: 'req-1',
    });
    expect(error.status).toBe(401);
    expect(error.code).toBe('unauthorized');
    expect(error.requestId).toBe('req-1');
    expect(error.kind).toBe('auth');
    expect(error.retryable).toBe(false);
    expect(error.fieldErrors).toEqual([]);
  });

  it('timeout 归为可重试的超时错误', () => {
    const error = new ApiError({ message: '超时', status: 408, code: 'timeout' });
    expect(error.retryable).toBe(true);
    expect(errorTitle(error)).toBe('请求超时');
  });

  it('fieldErrorMap 只使用 path/message', () => {
    const error = new ApiError({
      message: '校验失败',
      status: 422,
      fieldErrors: [
        { path: 'body.name', message: '必填' },
        { path: '', message: '忽略' },
      ],
    });
    expect(fieldErrorMap(error)).toEqual({ 'body.name': '必填' });
  });

  it('非 ApiError 使用固定文案', () => {
    expect(errorTitle(new Error('boom'))).toBe('请求失败');
  });
});
