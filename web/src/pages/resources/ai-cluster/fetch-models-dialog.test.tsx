import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UpstreamKeyItem } from '../ai-model/types';
import type { AiModelFormValues } from '../ai-model/schema';
import { FetchModelsDialog } from './fetch-models-dialog';
import type { FetchModelsState } from './use-fetch-models';
import type { ClusterEditor } from './use-cluster-editor';

function modelRow(model: string, mappings: string[] = []): AiModelFormValues['models'][number] {
  return {
    model,
    mappings,
    enabled: true,
    type: 'chat',
    endpoints: [],
  } as unknown as AiModelFormValues['models'][number];
}

function values(models: AiModelFormValues['models'] = []): AiModelFormValues {
  return {
    name: '演示集群',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com/v1',
    auth: 'auto',
    models,
  } as AiModelFormValues;
}

function makeFetch(partial: Partial<FetchModelsState> = {}): FetchModelsState {
  return {
    open: true,
    setOpen: vi.fn(),
    loading: false,
    error: null,
    blocked: null,
    models: [],
    search: '',
    setSearch: vi.fn(),
    selected: new Set<string>(),
    toggle: vi.fn(),
    selectAllAvailable: vi.fn(),
    availableCount: 0,
    canConfirm: false,
    confirm: vi.fn(() => 0),
    retry: vi.fn(),
    close: vi.fn(),
    ...partial,
  };
}

function makeEditor(
  options: {
    fetch?: FetchModelsState;
    formValues?: AiModelFormValues;
  } = {},
): ClusterEditor {
  const enabledKey: Partial<UpstreamKeyItem> = { id: 1, name: 'key-a', enabled: true, sort: 0 };
  return {
    values: options.formValues ?? values(),
    fetch: options.fetch ?? makeFetch(),
    keys: {
      data: {
        max: 10,
        count: 1,
        enabledCount: 1,
        items: [enabledKey as UpstreamKeyItem],
      },
    },
    goToField: vi.fn(),
  } as unknown as ClusterEditor;
}

describe('FetchModelsDialog · 列表与勾选', () => {
  it('显示连接摘要、计数、已存在/对外名占用不可选', () => {
    const editor = makeEditor({
      formValues: values([modelRow('gpt-4o', ['alias'])]),
      fetch: makeFetch({
        models: ['gpt-4o', 'alias', 'new-model'],
        availableCount: 1,
      }),
    });
    render(<FetchModelsDialog editor={editor} />);
    expect(screen.getByRole('heading', { name: '从上游获取模型' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'api.example.com/v1 · 鉴权：自动 · 密钥：第一个启用（key-a） · 只读取模型列表。',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('共 3 个，可添加 1 个')).toBeInTheDocument();
    expect(screen.getByTestId('fetch-selected-status')).toHaveTextContent('已选择 0 个模型');
    expect(screen.getByText('已存在')).toBeInTheDocument();
    expect(screen.getByText('对外名已被占用')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '选择模型 gpt-4o' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '选择模型 alias' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '选择模型 new-model' })).not.toBeDisabled();
    expect(screen.getByText('新模型类型为对话，端点需手动补全。')).toBeInTheDocument();
  });

  it('勾选调用 toggle；全选/搜索走状态回调', () => {
    const fetch = makeFetch({ models: ['new-model'], availableCount: 1 });
    render(<FetchModelsDialog editor={makeEditor({ fetch })} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '选择模型 new-model' }));
    expect(fetch.toggle).toHaveBeenCalledWith('new-model');
    fireEvent.click(screen.getByRole('button', { name: '全选可添加' }));
    expect(fetch.selectAllAvailable).toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索模型 ID' }), {
      target: { value: 'new' },
    });
    expect(fetch.setSearch).toHaveBeenCalledWith('new');
  });
});

describe('FetchModelsDialog · 确认与关闭', () => {
  it('确认只调用 confirm，并播报新增数、聚焦第一张新增卡编辑按钮', async () => {
    const fetch = makeFetch({
      models: ['new-model'],
      availableCount: 1,
      selected: new Set(['new-model']),
      canConfirm: true,
      confirm: vi.fn(() => 1),
    });
    const editor = makeEditor({ fetch, formValues: values([modelRow('gpt-4o')]) });
    const view = render(
      <>
        <FetchModelsDialog editor={editor} />
        <button type="button" data-testid="model-edit-1">
          编辑模型
        </button>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: '添加 1 个模型' }));
    expect(fetch.confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('fetch-announce')).toHaveTextContent('已添加 1 个模型。');
    // 真实 hook 的 confirm 会关闭弹窗；模拟关闭以解除 Radix 焦点陷阱后再断言聚焦。
    view.rerender(
      <>
        <FetchModelsDialog
          editor={makeEditor({
            fetch: { ...fetch, open: false },
            formValues: values([modelRow('gpt-4o')]),
          })}
        />
        <button type="button" data-testid="model-edit-1">
          编辑模型
        </button>
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('model-edit-1')).toHaveFocus());
  });

  it('取消/关闭调用 close，不改变草稿', () => {
    const fetch = makeFetch({ models: ['new-model'], availableCount: 1 });
    render(<FetchModelsDialog editor={makeEditor({ fetch })} />);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(fetch.close).toHaveBeenCalled();
  });
});

describe('FetchModelsDialog · 四态与阻断', () => {
  it('加载态显示进度与骨架', () => {
    render(<FetchModelsDialog editor={makeEditor({ fetch: makeFetch({ loading: true }) })} />);
    expect(screen.getByText('正在获取模型…')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: '正在获取模型' })).toBeInTheDocument();
  });

  it('空列表提示并可重试', () => {
    const fetch = makeFetch({ models: [] });
    render(<FetchModelsDialog editor={makeEditor({ fetch })} />);
    expect(screen.getByText('上游没有返回模型。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(fetch.retry).toHaveBeenCalled();
  });

  it('缺 baseUrl 阻断且不发请求，可去基础信息', () => {
    const fetch = makeFetch({ blocked: '先填写接口地址。' });
    const editor = makeEditor({ fetch });
    render(<FetchModelsDialog editor={editor} />);
    expect(screen.getByTestId('fetch-blocked')).toHaveTextContent('先填写接口地址。');
    expect(screen.queryByTestId('fetch-confirm')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '去基础信息' }));
    expect(fetch.close).toHaveBeenCalled();
    expect(editor.goToField).toHaveBeenCalledWith('baseUrl');
  });

  it('401 错误显示可读原因、重试与去基础信息', () => {
    const fetch = makeFetch({
      error: '密钥被上游拒绝（HTTP 401），请检查密钥或鉴权方式。',
    });
    const editor = makeEditor({ fetch });
    render(<FetchModelsDialog editor={editor} />);
    expect(
      screen.getByText('密钥被上游拒绝（HTTP 401），请检查密钥或鉴权方式。'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(fetch.retry).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '去基础信息' }));
    expect(fetch.close).toHaveBeenCalled();
    expect(editor.goToField).toHaveBeenCalledWith('auth');
  });

  it('搜索无匹配时提供清除搜索', () => {
    const fetch = makeFetch({ models: [], search: 'zzz' });
    render(<FetchModelsDialog editor={makeEditor({ fetch })} />);
    expect(screen.getByText('没有匹配的模型')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(fetch.setSearch).toHaveBeenCalledWith('');
  });
});
