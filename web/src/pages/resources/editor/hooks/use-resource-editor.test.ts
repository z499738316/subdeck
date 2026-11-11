import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { markTokenCleared, markTokenSet } from '../token-state';
import { useResourceEditor } from './use-resource-editor';

const TOKEN = 'stored-secret-token-value';
const ID = 7;

function resource(overrides: Partial<ResourceDetail> = {}): ResourceDetail {
  return {
    id: ID,
    slug: 'raw-7k2m9q1x',
    name: '演示配置',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    publicPath: '/raw/raw-7k2m9q1x.txt',
    stats: {},
    content: 'demo',
    ...overrides,
  };
}

const reload = vi.fn(async () => undefined);

afterEach(() => {
  secretVault.clear();
  markTokenSet(ID);
  vi.clearAllMocks();
});

describe('useResourceEditor 访问密钥状态（P3-2）', () => {
  it('vault 为空但缓存标记 hasAccessToken=true 时仍判定有密钥', () => {
    const marked = resource({ stats: { hasAccessToken: true } });
    const { result } = renderHook(() => useResourceEditor(marked, reload));

    expect(secretVault.has(resourceSecretKey(ID))).toBe(false);
    expect(result.current.hasStoredToken).toBe(true);
  });

  it('后台 refetch 写入标记后同步为有密钥', () => {
    const initial = resource();
    const refreshed = resource({ revision: 2, stats: { hasAccessToken: true } });
    const { result, rerender } = renderHook(
      ({ res }: { res: ResourceDetail }) => useResourceEditor(res, reload),
      { initialProps: { res: initial } },
    );
    expect(result.current.hasStoredToken).toBe(false);

    rerender({ res: refreshed });

    expect(result.current.hasStoredToken).toBe(true);
  });

  it('显式清除后标记变 false，回到公开地址', () => {
    secretVault.set(resourceSecretKey(ID), TOKEN);
    const initial = resource({ stats: { hasAccessToken: true } });
    const cleared = resource({ revision: 2, stats: { hasAccessToken: false } });
    const { result, rerender } = renderHook(
      ({ res }: { res: ResourceDetail }) => useResourceEditor(res, reload),
      { initialProps: { res: initial } },
    );
    expect(result.current.hasStoredToken).toBe(true);

    // 服务端已清除：sanitize 删除 vault 键并写入 hasAccessToken=false。
    secretVault.delete(resourceSecretKey(ID));
    rerender({ res: cleared });

    expect(result.current.hasStoredToken).toBe(false);
  });

  it('已确认清除优先于滞后的 vault/标记', () => {
    secretVault.set(resourceSecretKey(ID), TOKEN);
    markTokenCleared(ID);
    const marked = resource({ stats: { hasAccessToken: true } });

    const { result } = renderHook(() => useResourceEditor(marked, reload));

    expect(result.current.hasStoredToken).toBe(false);
  });

  it('标记缺失但 vault 有密钥时判定有密钥', () => {
    secretVault.set(resourceSecretKey(ID), TOKEN);
    const plain = resource();

    const { result } = renderHook(() => useResourceEditor(plain, reload));

    expect(result.current.hasStoredToken).toBe(true);
  });
});
