import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Resource } from '@/lib/api-types';
import { toast } from '@/lib/toast';
import { useResourceActions } from './use-resource-actions';

const mutations = vi.hoisted(() => ({
  update: vi.fn(),
  duplicateAsync: vi.fn(),
  syncAsync: vi.fn(),
  removeAsync: vi.fn(),
}));

vi.mock('./use-resource-mutations', () => ({
  useResourceMutations: () => ({
    update: { mutateAsync: mutations.update },
    duplicate: { mutateAsync: mutations.duplicateAsync },
    sync: { mutateAsync: mutations.syncAsync },
    remove: { mutateAsync: mutations.removeAsync },
  }),
}));

vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), dismissAll: vi.fn() },
}));

const resource = {
  id: 101,
  name: '资源 A',
  enabled: true,
  revision: 3,
} as unknown as Resource;

let latest: ReturnType<typeof useResourceActions> | null = null;

function Harness() {
  latest = useResourceActions();
  return <span data-testid="toggling">{latest.togglingId ?? 'none'}</span>;
}

function renderHarness() {
  return render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(mutations.update).mockReset();
  vi.mocked(mutations.duplicateAsync).mockReset();
  vi.mocked(mutations.syncAsync).mockReset();
  vi.mocked(mutations.removeAsync).mockReset();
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
      id: 101,
      enabled: false,
      revision: 3,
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
});
