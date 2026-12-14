import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpstreamKeyItem, UpstreamKeyTestResult, UpstreamKeysData } from '../ai-model/types';
import type { UpstreamKeysEditor } from '../ai-model/use-upstream-keys';
import { KeyPanel } from './key-panel';
import {
  AUTH_NONE_NOTICE,
  KEY_LIST_COOLDOWN_HINT,
  KEY_LIST_HINT,
  LAST_ENABLED_REASON,
  ORDER_FAILED,
} from './key-actions';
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

function modelRow(type = 'chat', enabled = true): Record<string, unknown> {
  return { model: 'up', mappings: ['up'], enabled, type, endpoints: [] };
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

function testResult(partial: Partial<UpstreamKeyTestResult> = {}): UpstreamKeyTestResult {
  return { ok: true, latencyMs: 12, status: 200, errorKind: '', key: null, ...partial };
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
    testKey: vi.fn(async (): Promise<UpstreamKeyTestResult> => testResult()),
    ...partial,
  };
}

function makeEditor(
  options: {
    keys?: UpstreamKeysEditor;
    auth?: 'auto' | 'none';
    saving?: boolean;
    models?: Array<Record<string, unknown>>;
  } = {},
): ClusterEditor {
  return {
    values: {
      auth: options.auth ?? 'auto',
      baseUrl: 'https://api.example.com',
      models: options.models ?? [modelRow('chat')],
    },
    saving: options.saving ?? false,
    test: { testing: false },
    keys: options.keys ?? makeKeys(),
  } as unknown as ClusterEditor;
}

function rowEls(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-testid^="key-row-"]'));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('KeyPanel · 有序列表', () => {
  it('按 sort 升序展示 #序号/状态标签/名称/mask；meta 显示启用数与上限', () => {
    const items = [
      key({ id: 3, name: '第三个', sort: 2, enabled: false }),
      key({ id: 1, name: '第一个', sort: 0, enabled: true }),
      key({
        id: 2,
        name: '第二个',
        sort: 1,
        enabled: true,
        cooling: true,
        cooldownUntil: new Date(Date.now() + 270_000).toISOString(),
      }),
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
    expect(rows[1].textContent).toContain('冷却 · 剩 5 分钟');
    expect(rows[2].textContent).toContain('#3');
    expect(rows[2].textContent).toContain('停用');
    expect(rows[0].textContent).toContain('sk-…a1b2');
    expect(screen.getByText('2 个启用 / 上限 10')).toBeInTheDocument();
    expect(screen.getByText(KEY_LIST_HINT)).toBeInTheDocument();
    expect(screen.getByText(KEY_LIST_COOLDOWN_HINT)).toBeInTheDocument();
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

describe('KeyPanel · 状态标签与元信息', () => {
  it('状态标签优先级：停用 > 冷却 > 启用，testid 绑定行 id', () => {
    const items = [
      key({ id: 11, name: 'A', sort: 0, enabled: true }),
      key({ id: 12, name: 'B', sort: 1, enabled: false }),
      key({
        id: 13,
        name: 'C',
        sort: 2,
        enabled: true,
        cooling: true,
        cooldownUntil: new Date(Date.now() + 270_000).toISOString(),
      }),
      key({
        id: 14,
        name: 'D',
        sort: 3,
        enabled: false,
        cooling: true,
        cooldownUntil: new Date(Date.now() + 600_000).toISOString(),
      }),
    ];
    render(<KeyPanel editor={makeEditor({ keys: makeKeys({ data: data(items) }) })} />);
    expect(screen.getByTestId('key-status-11')).toHaveTextContent('启用');
    expect(screen.getByTestId('key-status-12')).toHaveTextContent('停用');
    expect(screen.getByTestId('key-status-13')).toHaveTextContent('冷却 · 剩 5 分钟');
    expect(screen.getByTestId('key-status-14')).toHaveTextContent('停用');
  });

  it('冷却结束不刷新页面自动变回启用', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const items = [
      key({
        cooling: true,
        cooldownUntil: new Date(Date.now() + 2_200).toISOString(),
        failureCount: 1,
      }),
    ];
    render(<KeyPanel editor={makeEditor({ keys: makeKeys({ data: data(items) }) })} />);
    expect(screen.getByTestId('key-status-1')).toHaveTextContent('冷却 · 剩 3 秒');
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('key-status-1')).toHaveTextContent('冷却 · 剩 2 秒');
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId('key-status-1')).toHaveTextContent('启用');
  });

  it('cooldownUntil 缺失时回退「冷却」并触发一次列表 refetch', async () => {
    const keys = makeKeys({ data: data([key({ cooling: true, cooldownUntil: '' })]) });
    render(<KeyPanel editor={makeEditor({ keys })} />);
    expect(screen.getByTestId('key-status-1')).toHaveTextContent('冷却');
    await waitFor(() => expect(keys.refetch).toHaveBeenCalledTimes(1));
  });
});

describe('KeyPanel · 元信息', () => {
  it('当前未使用；最近使用与失败次数并存；不再出现冷却小字', () => {
    const items = [
      key({ id: 21, name: '未使用', sort: 0 }),
      key({
        id: 22,
        name: '有记录',
        sort: 1,
        lastUsedAt: new Date(Date.now() - 60_000).toISOString(),
        failureCount: 2,
      }),
    ];
    render(<KeyPanel editor={makeEditor({ keys: makeKeys({ data: data(items) }) })} />);
    const first = screen.getByTestId('key-row-21');
    const second = screen.getByTestId('key-row-22');
    expect(first.textContent).toContain('未使用');
    expect(second.textContent).toMatch(/最近使用 /);
    expect(second.textContent).toContain('失败 2 次');
    expect(second.textContent).not.toContain('未使用');
    expect(document.body.textContent).not.toContain('冷却至');
  });
});

describe('KeyPanel · 测试按钮显示矩阵', () => {
  it.each(['chat', 'embedding', 'rerank', 'tts', 'asr', 'image', 'moderation'])(
    '可测类型 %s 每把已保存密钥都显示测试按钮',
    (type) => {
      const keys = makeKeys({
        data: data([key({ id: 1 }), key({ id: 2, name: '备用', sort: 1 })]),
      });
      render(<KeyPanel editor={makeEditor({ keys, models: [modelRow(type)] })} />);
      expect(screen.getAllByRole('button', { name: /^测试密钥/ })).toHaveLength(2);
      expect(screen.getByTestId('key-test-result-1')).toBeInTheDocument();
    },
  );

  it('只有视频或没有启用可测模型行时不显示测试按钮', () => {
    const keys = makeKeys();
    const { unmount } = render(
      <KeyPanel editor={makeEditor({ keys, models: [modelRow('video')] })} />,
    );
    expect(screen.queryAllByRole('button', { name: /^测试密钥/ })).toHaveLength(0);
    unmount();

    render(
      <KeyPanel
        editor={makeEditor({
          keys,
          models: [modelRow('chat', false), modelRow('video')],
        })}
      />,
    );
    expect(screen.queryAllByRole('button', { name: /^测试密钥/ })).toHaveLength(0);
  });

  it('auth=none 没有测试按钮', () => {
    render(<KeyPanel editor={makeEditor({ keys: makeKeys(), auth: 'none' })} />);
    expect(screen.queryAllByRole('button', { name: /^测试密钥/ })).toHaveLength(0);
  });
});

describe('KeyPanel · 行内测试', () => {
  it('进行中按钮禁用、行 aria-busy，重复点击只发一次请求', async () => {
    let resolveTest: (value: UpstreamKeyTestResult) => void = () => undefined;
    const keys = makeKeys();
    keys.testKey = vi.fn(
      () =>
        new Promise<UpstreamKeyTestResult>((resolve) => {
          resolveTest = resolve;
        }),
    );
    render(<KeyPanel editor={makeEditor({ keys })} />);
    const button = screen.getByTestId('key-test-1');
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByTestId('key-row-1')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('key-test-result-1')).toHaveTextContent('测试中…');
    fireEvent.click(button);
    expect(keys.testKey).toHaveBeenCalledTimes(1);
    expect(keys.testKey).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));

    await act(async () => resolveTest(testResult({ latencyMs: 123 })));
    await waitFor(() =>
      expect(screen.getByTestId('key-test-result-1')).toHaveTextContent('通过 · 123 ms'),
    );
    expect(button).not.toBeDisabled();
    expect(screen.getByTestId('key-row-1')).not.toHaveAttribute('aria-busy');
  });

  it('失败结果只显示状态码或固定原因，逐行互不影响', async () => {
    const keys = makeKeys({
      data: data([key({ id: 1 }), key({ id: 2, name: '备用', sort: 1 })]),
    });
    keys.testKey = vi.fn(async (item) =>
      item.id === 1
        ? testResult({ ok: false, status: 401, errorKind: 'http_4xx' })
        : testResult({ ok: true, latencyMs: 100 }),
    );
    render(<KeyPanel editor={makeEditor({ keys })} />);
    fireEvent.click(screen.getByTestId('key-test-1'));
    fireEvent.click(screen.getByTestId('key-test-2'));
    await waitFor(() =>
      expect(screen.getByTestId('key-test-result-1')).toHaveTextContent('失败 · 401'),
    );
    await waitFor(() =>
      expect(screen.getByTestId('key-test-result-2')).toHaveTextContent('通过 · 100 ms'),
    );
  });
});

describe('KeyPanel · 测试结果本地状态', () => {
  it('结果只存在当前页面，重新挂载后清空', async () => {
    const keys = makeKeys({ data: data([key({ id: 1 })]) });
    keys.testKey = vi.fn(async () => testResult({ latencyMs: 8 }));
    const first = render(<KeyPanel editor={makeEditor({ keys })} />);
    fireEvent.click(screen.getByTestId('key-test-1'));
    await waitFor(() =>
      expect(screen.getByTestId('key-test-result-1')).toHaveTextContent('通过 · 8 ms'),
    );
    first.unmount();

    render(<KeyPanel editor={makeEditor({ keys })} />);
    expect(screen.getByTestId('key-test-result-1').textContent).toBe('');
  });

  it('结果文案不含密钥或上游地址', async () => {
    const keys = makeKeys({ data: data([key({ id: 1 })]) });
    keys.testKey = vi.fn(async () => testResult({ ok: false, status: 0, errorKind: 'network' }));
    render(<KeyPanel editor={makeEditor({ keys })} />);
    fireEvent.click(screen.getByTestId('key-test-1'));
    await waitFor(() =>
      expect(screen.getByTestId('key-test-result-1')).toHaveTextContent('失败 · 网络错误'),
    );
    const text = screen.getByTestId('key-test-result-1').textContent ?? '';
    expect(text).not.toContain('sk-');
    expect(text).not.toContain('api.example.com');
    expect(text).not.toContain('http');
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
