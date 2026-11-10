import { describe, expect, it } from 'vitest';
import { queryClient } from './query-client';

/*
 * 密钥可能在其它标签页或外部被清除，页面拿不到推送；窗口重新聚焦时
 * 至少回源一次，让 sanitize 重新按服务端响应校正 vault 与 hasAccessToken。
 */

describe('queryClient 默认配置', () => {
  it('窗口重新聚焦和断网重连时都会 refetch', () => {
    const queries = queryClient.getDefaultOptions().queries;

    expect(queries?.refetchOnWindowFocus).toBe(true);
    expect(queries?.refetchOnReconnect).toBe(true);
  });
});
