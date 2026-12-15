import * as React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import {
  createAggregateForm,
  type AggregateFormState,
  type AggregateResourcesState,
} from './aggregate-model';
import { FileFields, FilePublicLinkNote } from './kind-fields-file';

vi.mock('@/lib/api', () => ({ api: { aggregateLink: vi.fn() } }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));

afterEach(() => {
  vi.mocked(copyText).mockReset();
});

function resource(id: number, kind: 'opml' | 'raw', overrides: Partial<Resource> = {}): Resource {
  return {
    id,
    slug: `${kind}-${id}`,
    name: `${kind === 'opml' ? '订阅' : '通用'} ${id}`,
    kind,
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
    createdAt: '',
    updatedAt: '',
    stats: {},
    ...overrides,
  } as unknown as Resource;
}

function fileForm(overrides: Partial<AggregateFormState> = {}): AggregateFormState {
  return { ...createAggregateForm(null, 'file'), name: '文件聚合', ...overrides };
}

function editFileForm(overrides: Partial<AggregateFormState> = {}): AggregateFormState {
  return fileForm({ fileResourceIds: [1], tokenEnabled: false, tokenKind: 'keep', ...overrides });
}

function Harness({
  initial,
  resources,
  resourcesState,
  showErrors,
  existing,
}: {
  initial: AggregateFormState;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
  showErrors?: boolean;
  existing?: Aggregate | null;
}) {
  const [form, setForm] = React.useState(initial);
  return (
    <FileFields
      form={form}
      patch={(next) => setForm((current) => ({ ...current, ...next }))}
      resources={resources}
      resourcesState={resourcesState}
      showErrors={showErrors}
      existing={existing}
    />
  );
}

const opmlResources = [
  resource(1, 'opml', { name: '家庭订阅', stats: { feeds: 12 } }),
  resource(2, 'opml', { name: '备用订阅', stats: { feeds: 3 }, enabled: false }),
];
const rawResources = [resource(3, 'raw', { name: '通用片段', stats: { entries: 4, bytes: 100 } })];

describe('文件格式字段', () => {
  it('创建态默认 OPML，展示可用数量与合并说明', () => {
    render(<Harness initial={fileForm()} resources={opmlResources} />);
    const group = screen.getByRole('radiogroup', { name: '文件格式' });
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[1].getAttribute('aria-checked')).toBe('false');
    expect(group.textContent).toContain('合并 OPML 订阅，输出 .xml');
    expect(group.textContent).not.toContain('订阅清单');
    expect(screen.getByText('当前有 2 个 OPML 资源可选。')).not.toBeNull();
    expect(screen.getByText('按选择顺序合并；相同 xmlUrl 只保留首次出现。')).not.toBeNull();
    expect(screen.getByText('资源停用，启用后才能选择。')).not.toBeNull();
  });

  it('创建态切换 raw 清空已选并提示，原始资源列表随之切换', () => {
    render(
      <Harness
        initial={fileForm({ fileResourceIds: [1] })}
        resources={[...opmlResources, ...rawResources]}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: /raw/ }));
    expect(screen.getByText('已清空所选资源：OPML 与 raw 不能混选。')).not.toBeNull();
    expect(screen.getByText('当前有 1 个 raw 资源可选。')).not.toBeNull();
    expect(screen.getByText('raw 对应资源页的“通用”类型。')).not.toBeNull();
    expect(screen.getByText('按选择顺序拼接；片段之间不足一个换行时自动补一个。')).not.toBeNull();
    expect(screen.queryByText('家庭订阅')).toBeNull();
  });

  it('编辑态锁定格式并说明不可更改', () => {
    const existing = {
      id: 9,
      slug: 'file-7k2m9q1x',
      name: '文件聚合',
      kind: 'file',
      config: { format: 'raw', resourceIds: [3] },
      publicPath: '/raw/file-7k2m9q1x.txt',
      stats: {},
    } as unknown as Aggregate;
    render(
      <Harness
        initial={createAggregateForm(existing)}
        resources={rawResources}
        existing={existing}
      />,
    );
    const radios = screen.getAllByRole('radio');
    expect(radios[0]).toBeDisabled();
    expect(radios[1]).toBeDisabled();
    expect(radios[1].getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('格式创建后不可更改；如需另一种格式请新建聚合。')).not.toBeNull();
  });
});

describe('文件格式校验显示', () => {
  it('非法格式在格式组上标记 aria-invalid 并关联说明', () => {
    const form = fileForm();
    form.fileFormat = 'yaml' as never;
    render(<Harness initial={form} resources={opmlResources} showErrors />);
    const group = screen.getByRole('radiogroup', { name: '文件格式' });
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(group.getAttribute('aria-describedby')).toContain('file-format-error');
    expect(screen.getByText('文件格式无效')).not.toBeNull();
  });

  it('保存校验显示空选择错误与 aria-invalid', () => {
    render(<Harness initial={fileForm()} resources={opmlResources} showErrors />);
    expect(screen.getByRole('alert').textContent).toContain('请至少选择一个 OPML 资源');
    const group = screen.getByRole('group', { name: 'OPML 资源选择' });
    expect(group.parentElement?.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('文件资源选择与顺序', () => {
  it('单资源也显示有序列表与单资源说明', () => {
    render(<Harness initial={fileForm({ fileResourceIds: [1] })} resources={opmlResources} />);
    expect(screen.getByRole('list', { name: '已选资源顺序' }).textContent).toContain('家庭订阅');
    expect(screen.getByText('单资源也可以发布。')).not.toBeNull();
  });

  it('多资源上移/下移改变顺序并播报', () => {
    render(<Harness initial={fileForm({ fileResourceIds: [1, 2] })} resources={opmlResources} />);
    const list = screen.getByRole('list', { name: '已选资源顺序' });
    expect(list.textContent).toContain('家庭订阅');
    expect(list.textContent).toContain('备用订阅');
    expect(list.textContent).toContain('停用，生成时会跳过');
    fireEvent.click(screen.getByRole('button', { name: '下移「家庭订阅」' }));
    const listAfter = screen.getByRole('list', { name: '已选资源顺序' });
    expect(listAfter.textContent.indexOf('备用订阅')).toBeLessThan(
      listAfter.textContent.indexOf('家庭订阅'),
    );
    expect(screen.getByText('家庭订阅 已移到第 2 位')).not.toBeNull();
  });
});

describe('文件资源停用与异常', () => {
  it('已选资源停用保留并可保存；全部停用给出提示', () => {
    const disabled = [
      resource(1, 'opml', { name: '停用甲', enabled: false }),
      resource(2, 'opml', { name: '停用乙', enabled: false }),
    ];
    render(<Harness initial={fileForm({ fileResourceIds: [1] })} resources={disabled} />);
    expect(screen.getByText('停用，生成时会跳过')).not.toBeNull();
    expect(screen.getByText('所选资源均停用；生成时会返回 502。')).not.toBeNull();
    expect(screen.getAllByText('当前 2 个 OPML 资源均停用。').length).toBeGreaterThan(0);
  });

  it('格式不匹配的行立即标记并阻断保存', () => {
    render(
      <Harness
        initial={fileForm({ fileFormat: 'raw', fileResourceIds: [1] })}
        resources={[resource(1, 'opml', { name: '不匹配资源' })]}
      />,
    );
    expect(screen.getByText('不匹配')).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(
      '所选资源与当前格式不匹配，请重新选择。',
    );
  });

  it('已删除资源的行立即标记并阻断保存', () => {
    render(<Harness initial={fileForm({ fileResourceIds: [404] })} resources={opmlResources} />);
    expect(screen.getByText('已移除')).not.toBeNull();
    expect(screen.getByText('资源 #404')).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('该资源已删除，保存前请移除。');
  });
});

describe('文件资源加载状态', () => {
  it('资源加载中显示骨架与已选兜底，不误判删除', () => {
    render(
      <Harness
        initial={fileForm({ fileResourceIds: [7] })}
        resources={[]}
        resourcesState={{ loading: true, error: false, retry: vi.fn() }}
      />,
    );
    expect(screen.getAllByText('正在加载资源…').length).toBeGreaterThan(0);
    expect(screen.getByText('资源 #7')).not.toBeNull();
    expect(screen.queryByText('已移除')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('资源加载失败显示重试与未加载提示，重试可触发', () => {
    const retry = vi.fn();
    render(
      <Harness
        initial={fileForm({ fileResourceIds: [7] })}
        resources={[]}
        resourcesState={{ loading: false, error: true, retry }}
      />,
    );
    expect(screen.getByText('资源列表加载失败')).not.toBeNull();
    expect(screen.getByText('资源列表未加载，保存时由服务端校验。')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('已移除')).toBeNull();
  });

  it('没有同格式资源时给出新建提示', () => {
    render(<Harness initial={fileForm()} resources={rawResources} />);
    expect(screen.getAllByText('没有可选的 OPML 资源').length).toBeGreaterThan(0);
    expect(screen.getByText('先在资源页新建 OPML 资源。')).not.toBeNull();
    expect(screen.getByText('当前没有 OPML 资源。')).not.toBeNull();
  });
});

function fileAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 61,
    slug: 'file-7k2m9q1x',
    name: '演示文件',
    kind: 'file',
    collection: 'default',
    config: { format: 'opml', resourceIds: [1] },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '',
    createdAt: '',
    updatedAt: '',
    subscriptions: [],
    publicPath: '/opml/file-7k2m9q1x.xml',
    hasAccessToken: false,
    stats: {},
    ...overrides,
  };
}

describe('FilePublicLinkNote 编辑态公开链接', () => {
  it('显示公开链接并可直接复制；token 待保存时禁用并提示保存后可用', () => {
    render(
      <MemoryRouter>
        <FilePublicLinkNote existing={fileAggregate()} form={editFileForm()} />
      </MemoryRouter>,
    );
    expect(screen.getByText('/opml/file-7k2m9q1x.xml')).not.toBeNull();
    expect(screen.getByText('创建后固定，不可修改；重命名和成员调整不会改变。')).not.toBeNull();
    expect(screen.getByRole('button', { name: '复制链接：演示文件' })).toBeEnabled();

    render(
      <MemoryRouter>
        <FilePublicLinkNote
          existing={fileAggregate()}
          form={fileForm({ tokenKind: 'set', tokenValue: 'pending-token' })}
        />
      </MemoryRouter>,
    );
    const buttons = screen.getAllByRole('button', { name: '复制链接：演示文件' });
    expect(buttons[1]).toBeDisabled();
    expect(screen.getByText('保存后可用')).not.toBeNull();
  });

  it('受保护聚合走二次确认，token 只进剪贴板', async () => {
    vi.mocked(copyText).mockResolvedValue({ ok: true });
    const existing = fileAggregate({ hasAccessToken: true });
    vi.mocked(api.aggregateLink).mockResolvedValue({
      data: {
        url: 'https://deck.example.com/opml/file-7k2m9q1x.xml?token=stored-token',
        publicPath: '/opml/file-7k2m9q1x.xml',
        kind: 'file',
        hasAccessToken: true,
      },
    });
    render(
      <MemoryRouter>
        <FilePublicLinkNote
          existing={existing}
          form={editFileForm({ tokenEnabled: true, tokenKind: 'keep' })}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '复制受保护链接：演示文件' }));
    expect(await screen.findByText('复制受保护的链接？')).not.toBeNull();
    expect(document.body.innerHTML).not.toContain('stored-token');
    fireEvent.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toContain(
      '/opml/file-7k2m9q1x.xml?token=stored-token',
    );
  });
});

describe('FilePublicLinkNote 停用与空态', () => {
  it('停用聚合附 404 提示但复制仍可用', () => {
    render(
      <MemoryRouter>
        <FilePublicLinkNote existing={fileAggregate({ enabled: false })} form={editFileForm()} />
      </MemoryRouter>,
    );
    expect(screen.getByText('当前停用，链接返回 404。')).not.toBeNull();
    expect(screen.getByRole('button', { name: '复制链接：演示文件' })).toBeEnabled();
  });
});
