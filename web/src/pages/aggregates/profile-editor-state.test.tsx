import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { ApiError } from '@/lib/errors';
import { defaultProfileConfig } from './profile-model';
import { useProfileSaveState, type ProfileDraft } from './profile-editor-state';

const apiMocks = vi.hoisted(() => ({ updateAggregate: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function profileAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 9,
    slug: 'profile-main',
    name: '整包配置',
    kind: 'profile',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 5,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    subscriptions: [],
    publicPath: '/profile/profile-main.yaml',
    stats: {},
    ...overrides,
  } as Aggregate;
}

function draft(overrides: Partial<ProfileDraft> = {}): ProfileDraft {
  return {
    name: '整包配置',
    enabled: true,
    config: defaultProfileConfig(),
    ...overrides,
  };
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  apiMocks.updateAggregate.mockResolvedValue({
    data: { aggregate: profileAggregate({ revision: 6 }), warnings: [] },
  });
});

describe('useProfileSaveState', () => {
  it('保存请求体不含 revision/force，修订号走第三参 If-Match', async () => {
    const setDirty = vi.fn();
    const { result } = renderHook(
      () => useProfileSaveState(profileAggregate(), draft(), setDirty),
      { wrapper },
    );

    await act(async () => {
      await result.current.save();
    });

    expect(apiMocks.updateAggregate).toHaveBeenCalledTimes(1);
    expect(apiMocks.updateAggregate.mock.calls[0][0]).toBe(9);
    const payload = apiMocks.updateAggregate.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ name: '整包配置', slug: 'profile-main', kind: 'profile' });
    expect(payload).not.toHaveProperty('revision');
    expect(payload).not.toHaveProperty('force');
    expect(apiMocks.updateAggregate.mock.calls[0][2]).toBe(5);
    expect(setDirty).toHaveBeenCalledWith(false);
  });

  it('412 触发冲突刷新，不发送 force 覆盖', async () => {
    apiMocks.updateAggregate.mockRejectedValue(
      new ApiError({ message: '版本已变化', status: 412, code: 'precondition_failed' }),
    );
    const { result } = renderHook(() => useProfileSaveState(profileAggregate(), draft(), vi.fn()), {
      wrapper,
    });

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.conflictOpen).toBe(true);
    const payload = apiMocks.updateAggregate.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('force');
  });
});
