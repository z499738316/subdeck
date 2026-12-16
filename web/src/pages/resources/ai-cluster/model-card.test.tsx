import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { formModelRows } from '../ai-model/form-models';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import { ModelCard } from './model-card';
import { ModelCardGrid } from './model-card-grid';
import { clusterRowView, type ClusterRowView } from './row-view';
import type { ClusterEditor } from './use-cluster-editor';

function endpoint(
  name: string,
  type: string,
  path: string,
  method: 'POST' | 'GET' = 'POST',
): AiModelRowValues['endpoints'][number] {
  return { name, type, path, method };
}

function row(partial: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: 'glm-5',
    mappings: ['glm-5'],
    enabled: true,
    type: 'chat',
    endpoints: [endpoint('Anthropic', 'anthropic', '/v1/messages')],
    ...partial,
  } as AiModelRowValues;
}

function values(models: AiModelRowValues[]): AiModelFormValues {
  return {
    name: '演示集群',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com',
    models,
    auth: 'auto',
    thinkingPolicy: 'auto',
  };
}

function viewOf(formValues: AiModelFormValues, index: number): ClusterRowView {
  const view = clusterRowView(formValues, index);
  if (!view) throw new Error(`missing row ${index}`);
  return view;
}

function makeEditor(
  formValues: AiModelFormValues,
  overrides: Partial<ClusterEditor> = {},
): ClusterEditor {
  const editor = {
    values: formValues,
    rows: formModelRows(formValues),
    saving: false,
    hasEnabledKey: true,
    keys: { mutating: false },
    form: { setValue: vi.fn(), formState: { errors: {} } },
    test: {
      testing: false,
      targetIndex: null,
      run: vi.fn(),
      retry: vi.fn(),
      close: vi.fn(),
      result: null,
      warnings: [],
      error: null,
      testedAt: null,
    },
    fetch: {
      open: false,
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
      confirm: vi.fn(),
      retry: vi.fn(),
      close: vi.fn(),
    },
    drawer: { open: vi.fn() },
    goToMappings: vi.fn(),
    visibleRowIndexes: formValues.models.map((_, index) => index),
    modelFilter: { query: '', type: 'all', enabled: 'all' },
    setModelFilter: vi.fn(),
    clearModelFilter: vi.fn(),
    ...overrides,
  } as unknown as ClusterEditor;
  return editor;
}

function renderCard(editor: ClusterEditor, index = 0, total = 1) {
  const formValues = editor.values;
  return render(
    <ul aria-label="模型列表">
      <ModelCard
        editor={editor}
        row={viewOf(formValues, index)}
        total={total}
        onDeleteModel={vi.fn()}
      />
    </ul>,
  );
}

describe('ModelCard · 启用状态', () => {
  it('停用模型只保留开关与弱化名称，不再显示“停用”文字', () => {
    const formValues = values([row({ enabled: false })]);
    const editor = makeEditor(formValues);
    renderCard(editor);
    expect(screen.getByTestId('model-enabled-0')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('model-upstream-0')).toHaveClass('text-muted');
    expect(screen.queryByText('停用')).toBeNull();
  });

  it('启用模型名称使用常规文本色', () => {
    const formValues = values([row()]);
    const editor = makeEditor(formValues);
    renderCard(editor);
    expect(screen.getByTestId('model-enabled-0')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('model-upstream-0')).toHaveClass('text-text');
  });
});

describe('ModelCard · 测试连接', () => {
  it('可用时点击发起测试并带上行索引，不打开抽屉', () => {
    const formValues = values([row()]);
    const editor = makeEditor(formValues);
    renderCard(editor);
    const button = screen.getByTestId('model-test-0');
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(button);
    expect(editor.test.run).toHaveBeenCalledWith(0);
    expect(editor.drawer.open).not.toHaveBeenCalled();
  });

  it('无端点时不阻断：卡片显示自动默认，测试可用', () => {
    const formValues = values([row({ endpoints: [] })]);
    const editor = makeEditor(formValues);
    renderCard(editor);
    const button = screen.getByTestId('model-test-0');
    expect(button).toBeEnabled();
    expect(screen.getByTestId('model-endpoints-0').textContent).toContain(
      '未配置（自动：Anthropic /v1/messages）',
    );
    expect(document.body.textContent).not.toContain('未配置端点。');
    fireEvent.click(button);
    expect(editor.test.run).toHaveBeenCalledWith(0);
  });

  it('空端点 chat 的自动默认遵循资源 protocol（openai → Chat）', () => {
    const formValues = { ...values([row({ endpoints: [] })]), protocol: 'openai' as const };
    const editor = makeEditor(formValues);
    renderCard(editor);
    expect(screen.getByTestId('model-endpoints-0').textContent).toContain(
      '未配置（自动：Chat /v1/chat/completions）',
    );
  });
});

describe('ModelCard · 测试连接 · 视频与进行中', () => {
  it('视频模型禁用并显示测试说明', () => {
    const formValues = values([row({ type: 'video' })]);
    const editor = makeEditor(formValues);
    renderCard(editor);
    const button = screen.getByTestId('model-test-0');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '视频不支持测试，用 /v1/videos 创建任务验证。');
    expect(
      screen.getAllByText('视频不支持测试，用 /v1/videos 创建任务验证。').length,
    ).toBeGreaterThan(0);
  });

  it('本卡测试中显示 loading，其他卡测试中禁用', () => {
    const formValues = values([row(), row({ model: 'bge-m3', mappings: ['bge-m3'] })]);
    const editor = makeEditor(formValues, {
      test: {
        testing: true,
        targetIndex: 0,
        run: vi.fn(),
        retry: vi.fn(),
        close: vi.fn(),
        result: null,
        warnings: [],
        error: null,
        testedAt: null,
      } as ClusterEditor['test'],
    });
    render(
      <ul aria-label="模型列表">
        <ModelCard editor={editor} row={viewOf(formValues, 0)} total={2} onDeleteModel={vi.fn()} />
        <ModelCard editor={editor} row={viewOf(formValues, 1)} total={2} onDeleteModel={vi.fn()} />
      </ul>,
    );
    const active = screen.getByTestId('model-test-0');
    expect(active).toHaveTextContent('测试中…');
    expect(active).toHaveAttribute('aria-busy', 'true');
    const other = screen.getByTestId('model-test-1');
    expect(other).toBeDisabled();
    expect(other).toHaveAttribute('title', '测试中，请稍候');
  });
});

describe('ModelCard · 对外名跳转与点击隔离', () => {
  it('点击「N 个对外名」跳到映射 Tab 并聚焦该模型', () => {
    const formValues = values([row({ mappings: ['glm-5', 'glm-5-latest'] })]);
    const editor = makeEditor(formValues);
    renderCard(editor);
    fireEvent.click(screen.getByTestId('model-mapping-count-0'));
    expect(editor.goToMappings).toHaveBeenCalledWith(0);
  });

  it('网格中点击测试按钮不会冒泡打开抽屉', () => {
    const formValues = values([row()]);
    const editor = makeEditor(formValues);
    render(<ModelCardGrid editor={editor} onDeleteModel={vi.fn()} />);
    fireEvent.click(screen.getByTestId('model-test-0'));
    expect(editor.test.run).toHaveBeenCalledWith(0);
    expect(editor.drawer.open).not.toHaveBeenCalled();
  });
});
