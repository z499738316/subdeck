import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UpstreamKeyItem, UpstreamKeysData } from '../ai-model/types';
import type { UpstreamKeysEditor } from '../ai-model/use-upstream-keys';
import { KeyPanel } from './key-panel';
import { AUTH_NONE_NOTICE, LAST_ENABLED_REASON, ORDER_FAILED } from './key-actions';
import type { ClusterEditor } from './use-cluster-editor';

function key(partial: Partial<UpstreamKeyItem> = {}): UpstreamKeyItem {
  return {
    id: 1,
    name: '主账号',
    mask: 'sk-…a1b2',
    enabled: true,
    sort: 0,
    createdAt: '',
    lastUsedAt: '',
    cooldownUntil: '',
    cooling: false,
    failureCount: 0,
    lastErrorCode: '',
    ...partial,
  };
}

function data(items: UpstreamKeyItem[], partial: Partial<UpstreamKeysData> = {}): UpstreamKeysData {
  return {
    max: 10,
    count: items.length,
    enabledCount: items.filter((item) => item.enabled).length,
    items,
    ...partial,
  };
}

function makeKeys(partial: Partial<UpstreamKeysEditor> = {}): UpstreamKeysEditor {
  const items = partial.data?.items ?? [
    key(),
    key({ id: 2, name: '备用', enabled: false, sort: 1 }),
  ];
  return {
    data: data(items),
    isLoading: false,
    queryError: null,
    refetch: vi.fn(),
    mutating: false,
    actionError: null,
    clearActionError: vi.fn(),
    canAdd: true,
    create: vi.fn(async () => true),
    update: vi.fn(async () => true),
    toggle: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    reorder: vi.fn(async () => true),
    ...partial,
  };
}

function makeEditor(
  options: {
    keys?: UpstreamKeysEditor;
    auth?: 'auto' | 'none';
    saving?: boolean;
  } = {},
): ClusterEditor {
  return {
    values: { auth: options.auth ?? 'auto', baseUrl: 'https://api.example.com', models: [] },
    saving: options.saving ?? false,
    test: { testing: false },
    keys: options.keys ?? makeKeys(),
  } as unknown as ClusterEditor;
}

function rowEls(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="key-row-"]'));
}

describe('KeyPanel · 有序列表', () => {
  it('按 sort 升序展示 #序号/状态灯+文字/名称/mask；meta 显示启用数与上限', () => {
    const items = [
      key({ id: 3, name: '第三个', sort: 2, enabled: false }),
      key({ id: 1, name: '第一个', sort: 0, enabled: true }),
      key({ id: 2, name: '第二个', sort: 1, enabled: true, cooling: true }),
    ];
    const { container } = render(
      <KeyPanel editor={makeEditor({ keys: makeKeys({ data: data(items) }) })} />,
    );
    const rows = rowEls(container);
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('#1');
    expect(rows[0].textContent).toContain('第一个');
    expect(rows[0].textContent).toContain('启用');
    expect(rows[1].textContent).toContain('#2');
    expect(rows[1].textContent).toContain('冷却中');
    expect(rows[2].textContent).toContain('#3');
    expect(rows[2].textContent).toContain('已停用');
    expect(rows[0].textContent).toContain('sk-…a1b2');
    expect(screen.getByText('2 个启用 / 上限 10')).toBeInTheDocument();
    expect(
      screen.getByText('按列表顺序使用，第一个启用的密钥优先。失败只进入冷却，不会自动禁用。'),
    ).toBeInTheDocument();
    expect(screen.getByText('密钥修改即时生效。')).toBeInTheDocument();
  });

  it('行内启停调用 toggle；首行上移、末行下移禁用', () => {
    const keys = makeKeys();
    render(<KeyPanel editor={makeEditor({ keys })} />);
    fireEvent.click(screen.getByRole('switch', { name: '启用密钥「备用」' }));
    expect(keys.toggle).toHaveBeenCalledWith(expect.objectContaining({ id: 2, enabled: false }));

    expect(screen.getByRole('button', { name: '上移密钥「主账号」' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下移密钥「备用」' })).toBeDisabled();
  });
});

describe('KeyPanel · 启用保护与删除', () => {
  it('最后一个启用密钥禁止禁用/删除，并给出原因', () => {
    render(<KeyPanel editor={makeEditor({ keys: makeKeys() })} />);
    const toggle = screen.getByRole('switch', { name: '启用密钥「主账号」' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-describedby', 'key-last-enabled-reason');
    expect(screen.getByRole('button', { name: '删除密钥「主账号」' })).toBeDisabled();
    expect(screen.getByText(LAST_ENABLED_REASON)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: '启用密钥「备用」' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: '删除密钥「备用」' })).not.toBeDisabled();
  });

  it('两个启用时互不禁用；删除确认调用 remove', async () => {
    const keys = makeKeys({
      data: data([key(), key({ id: 2, name: '备用', enabled: true, sort: 1 })]),
    });
    render(<KeyPanel editor={makeEditor({ keys })} />);
    expect(screen.getByRole('switch', { name: '启用密钥「主账号」' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: '删除密钥「主账号」' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '删除密钥「主账号」' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('删除密钥「主账号」？')).toBeInTheDocument();
    expect(within(dialog).getByText('删除后无法恢复。')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '删除密钥' }));
    await waitFor(() =>
      expect(keys.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 1 })),
    );
  });
});

describe('KeyPanel · 排序', () => {
  it('上移/下移乐观更新；失败提示并恢复原顺序、refetch', async () => {
    let resolveReorder: (value: boolean) => void = () => undefined;
    const keys = makeKeys();
    keys.reorder = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveReorder = resolve;
        }),
    );
    const { container } = render(<KeyPanel editor={makeEditor({ keys })} />);
    expect(rowEls(container)[0].textContent).toContain('主账号');
    fireEvent.click(screen.getByRole('button', { name: '下移密钥「主账号」' }));
    expect(keys.reorder).toHaveBeenCalledWith([2, 1]);
    expect(rowEls(container)[0].textContent).toContain('备用');
    await act(async () => resolveReorder(false));
    await waitFor(() =>
      expect(screen.getByTestId('key-order-error')).toHaveTextContent(ORDER_FAILED),
    );
    expect(keys.refetch).toHaveBeenCalled();
    expect(screen.getByTestId('key-order-status')).toHaveTextContent(ORDER_FAILED);
    expect(rowEls(container)[0].textContent).toContain('主账号');
  });
});

describe('KeyPanel · 上限与只读', () => {
  it('达到上限时新增禁用并显示原因', () => {
    const items = Array.from({ length: 10 }, (_, index) =>
      key({ id: index + 1, name: `密钥 ${index + 1}`, sort: index }),
    );
    render(
      <KeyPanel
        editor={makeEditor({
          keys: makeKeys({ data: data(items, { count: 10, max: 10 }), canAdd: false }),
        })}
      />,
    );
    const add = screen.getByTestId('key-add');
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', '最多 10 个密钥');
    expect(screen.getByTestId('key-add-reason')).toHaveTextContent('最多 10 个密钥');
  });

  it('auth=none 整面板只读并提示', () => {
    const keys = makeKeys();
    render(<KeyPanel editor={makeEditor({ keys, auth: 'none' })} />);
    expect(screen.getByTestId('key-auth-none')).toHaveTextContent(AUTH_NONE_NOTICE);
    expect(screen.getByTestId('key-add')).toBeDisabled();
    expect(screen.getByRole('switch', { name: '启用密钥「主账号」' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '编辑密钥「主账号」' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除密钥「备用」' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '上移密钥「备用」' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下移密钥「主账号」' })).toBeDisabled();
  });
});

describe('KeyPanel · 空态与错误', () => {
  it('空态显示新增入口；加载与错误态可恢复', async () => {
    const emptyKeys = makeKeys({ data: data([]) });
    const { unmount } = render(<KeyPanel editor={makeEditor({ keys: emptyKeys })} />);
    expect(screen.getByText('还没有密钥')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByTestId('key-empty')).getByRole('button', { name: '新增密钥' }),
    );
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    unmount();

    render(<KeyPanel editor={makeEditor({ keys: makeKeys({ isLoading: true }) })} />);
    expect(screen.getByRole('status', { name: '正在加载密钥' })).toBeInTheDocument();
  });

  it('列表错误显示重试并调用 refetch', () => {
    const keys = makeKeys({ queryError: '密钥加载失败' });
    render(<KeyPanel editor={makeEditor({ keys })} />);
    expect(screen.getByText('密钥加载失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(keys.refetch).toHaveBeenCalled();
  });
});
