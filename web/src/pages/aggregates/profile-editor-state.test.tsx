import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import type { AggregateKeyView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { defaultProfileConfig } from './profile-model';
import { ProfileEditorFooter } from './profile-editor-parts';
import { ProfileBaseSection } from './profile-sections';
import { useProfileDraft, useProfileSaveState, type ProfileDraft } from './profile-editor-state';

const apiMocks = vi.hoisted(() => ({
  updateAggregate: vi.fn(),
  aggregateKeys: vi.fn(),
  setAggregateKeyEnabled: vi.fn(),
}));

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

function keyView(): AggregateKeyView {
  return {
    id: 1,
    name: '手机',
    remark: '',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T12:00:00Z',
    quota: null,
    budget: null,
  };
}

function ProfileDirtyHarness({ aggregate }: { aggregate: Aggregate }) {
  const { draft: state, dirty, patch } = useProfileDraft(aggregate);
  if (!state) return null;
  return (
    <>
      <ProfileBaseSection
        aggregate={aggregate}
        name={state.name}
        enabled={state.enabled}
        onName={(name) => patch({ name })}
        onEnabled={(enabled) => patch({ enabled })}
      />
      <ProfileEditorFooter
        draft={state}
        dirty={dirty}
        errors={[]}
        saving={false}
        onSave={vi.fn()}
      />
    </>
  );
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

describe('整包密钥操作与草稿状态', () => {
  it('密钥操作立即生效且不改变整包草稿的未保存状态', async () => {
    apiMocks.aggregateKeys.mockResolvedValue({
      data: [keyView()],
      meta: { max: 20, keyCount: 1, enabledKeyCount: 1 },
    });
    apiMocks.setAggregateKeyEnabled.mockResolvedValue({ data: { key: keyView() } });
    render(<ProfileDirtyHarness aggregate={profileAggregate()} />, { wrapper });
    expect(await screen.findByTestId('keys-list')).not.toBeNull();
    expect(screen.getByText(/所有修改已保存/)).toBeTruthy();
    const save = screen.getByRole('button', { name: /保存整包配置/ });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByTestId('key-toggle-1'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '停用密钥' }));
    await waitFor(() => expect(apiMocks.setAggregateKeyEnabled).toHaveBeenCalledWith(9, 1, false));
    expect(screen.getByText(/所有修改已保存/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /保存整包配置/ })).toBeDisabled();
  });
});
