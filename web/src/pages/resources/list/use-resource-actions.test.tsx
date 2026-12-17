import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { useResourceActions } from './use-resource-actions';

const mutations = vi.hoisted(() => ({
  update: vi.fn(),
  duplicateAsync: vi.fn(),
  syncAsync: vi.fn(),
  removeAsync: vi.fn(),
  sync: {
    isPending: false,
    variables: undefined as { id: number } | undefined,
  },
}));

vi.mock('./use-resource-mutations', () => ({
  useResourceMutations: () => ({
    update: { mutateAsync: mutations.update },
    duplicate: { mutateAsync: mutations.duplicateAsync },
    sync: {
      mutateAsync: mutations.syncAsync,
      get isPending() {
        return mutations.sync.isPending;
      },
      get variables() {
        return mutations.sync.variables;
      },
    },
    remove: { mutateAsync: mutations.removeAsync },
  }),
}));

vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), dismissAll: vi.fn() },
}));

const resource: ResourceSummary = {
  id: 101,
  slug: 'r-101',
  name: '资源 A',
  kind: 'raw',
  enabled: true,
  revision: 3,
};

let latest: ReturnType<typeof useResourceActions> | null = null;

function Harness() {
  latest = useResourceActions();
  return <span data-testid="toggling">{latest.togglingId ?? 'none'}</span>;
}

function renderHarness() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(mutations.update).mockReset();
  vi.mocked(mutations.duplicateAsync).mockReset();
  vi.mocked(mutations.syncAsync).mockReset();
  vi.mocked(mutations.removeAsync).mockReset();
  mutations.sync.isPending = false;
  mutations.sync.variables = undefined;
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
});

describe('useResourceActions 启停 pending', () => {
  it('连续调用只发一次请求，pending 期间暴露 togglingId，完成后清空', async () => {
    let resolveUpdate: ((value: unknown) => void) | null = null;
    mutations.update.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    renderHarness();
    expect(latest).not.toBeNull();

    await act(async () => {
      void latest?.enable(resource);
      void latest?.enable(resource);
    });

    expect(mutations.update).toHaveBeenCalledTimes(1);
    expect(mutations.update).toHaveBeenCalledWith({
      resource,
      enabled: false,
    });
    expect(latest?.togglingId).toBe(101);
    expect(screen.getByTestId('toggling').textContent).toBe('101');

    await act(async () => {
      resolveUpdate?.({});
      await Promise.resolve();
    });
    expect(latest?.togglingId).toBeNull();
    expect(screen.getByTestId('toggling').textContent).toBe('none');
  });

  it('失败时保留原状态、清空 pending 并提示错误', async () => {
    mutations.update.mockRejectedValue(new Error('boom'));
    renderHarness();

    await act(async () => {
      await latest?.enable(resource);
    });

    expect(mutations.update).toHaveBeenCalledTimes(1);
    expect(latest?.togglingId).toBeNull();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('启停成功提示去「已」', async () => {
    mutations.update.mockResolvedValue({});
    renderHarness();

    await act(async () => {
      await latest?.enable(resource);
    });

    expect(toast.success).toHaveBeenCalledWith('资源停用');
    expect(toast.success).not.toHaveBeenCalledWith('资源已停用');
  });
});

describe('useResourceActions 同步单飞', () => {
  it('同步 pending 时暴露 syncingId，未同步时为 null', () => {
    mutations.sync.isPending = true;
    mutations.sync.variables = { id: 101 };
    renderHarness();
    expect(latest?.syncingId).toBe(101);
  });

  it('没有同步进行时不暴露 syncingId', () => {
    renderHarness();
    expect(latest?.syncingId).toBeNull();
  });

  it('同步确认成功提示来源同步完成与变化说明；停用确认去「已」', async () => {
    mutations.syncAsync.mockResolvedValue({ data: { changed: true } });
    mutations.update.mockResolvedValue({});
    renderHarness();

    act(() => {
      latest?.request('sync', resource);
    });
    await act(async () => {
      await latest?.confirm();
    });
    expect(toast.success).toHaveBeenCalledWith('来源同步完成', '内容有变化');

    act(() => {
      latest?.request('disable', { ...resource, enabled: true });
    });
    await act(async () => {
      await latest?.confirm();
    });
    expect(toast.success).toHaveBeenCalledWith('资源停用');
  });
});
