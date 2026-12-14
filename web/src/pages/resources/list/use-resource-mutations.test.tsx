import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { useResourceMutations } from './use-resource-mutations';

const apiMocks = vi.hoisted(() => ({
  updateResource: vi.fn(),
  syncResource: vi.fn(),
  duplicateResource: vi.fn(),
  deleteResource: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

const resource: ResourceSummary = {
  id: 7,
  slug: 'r-7',
  name: '资源 7',
  kind: 'raw',
  enabled: true,
  revision: 3,
  interval: 86400,
  description: '',
  sourceUrl: '',
  sourceAutoUpdate: true,
  sourceInterval: 21600,
  behavior: 'classical',
  format: 'text',
};

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  apiMocks.updateResource.mockResolvedValue({ data: { resource, warnings: [] } });
  apiMocks.syncResource.mockResolvedValue({ data: { resource, changed: false } });
});

describe('useResourceMutations 写路径', () => {
  it('启停：合并 name/摘要字段，revision 只走 If-Match 第三参', async () => {
    const { result } = renderHook(() => useResourceMutations(), { wrapper });

    await act(async () => {
      await result.current.update.mutateAsync({ resource, enabled: false });
    });

    expect(apiMocks.updateResource).toHaveBeenCalledTimes(1);
    expect(apiMocks.updateResource).toHaveBeenCalledWith(
      7,
      {
        name: '资源 7',
        kind: 'raw',
        slug: 'r-7',
        enabled: false,
        interval: 86400,
        description: '',
        sourceUrl: '',
        sourceAutoUpdate: true,
        sourceInterval: 21600,
        behavior: 'classical',
        format: 'text',
      },
      3,
    );
    const body = apiMocks.updateResource.mock.calls[0][1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('revision');
    expect(body).not.toHaveProperty('content');
    expect(body).not.toHaveProperty('ruleType');
  });

  it('规则资源启停带契约要求的 ruleType', async () => {
    const { result } = renderHook(() => useResourceMutations(), { wrapper });
    const rules = { ...resource, kind: 'rules' as const, ruleType: 'proxy' };

    await act(async () => {
      await result.current.update.mutateAsync({ resource: rules, enabled: true });
    });

    expect(apiMocks.updateResource).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ name: '资源 7', kind: 'rules', ruleType: 'proxy', enabled: true }),
      3,
    );
  });

  it('来源同步：revision 走 If-Match 第三参，body 为空', async () => {
    const { result } = renderHook(() => useResourceMutations(), { wrapper });

    await act(async () => {
      await result.current.sync.mutateAsync(resource);
    });

    expect(apiMocks.syncResource).toHaveBeenCalledTimes(1);
    expect(apiMocks.syncResource).toHaveBeenCalledWith(7, undefined, 3);
  });
});
