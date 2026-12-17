import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UpstreamKeyItem } from '../ai-model/types';
import type { AiModelFormValues } from '../ai-model/schema';
import type { ModelTestState } from '../ai-model/use-model-test';
import { ModelTestDialog } from './model-test-dialog';
import type { ClusterRowView } from './row-view';
import type { ClusterEditor } from './use-cluster-editor';

function keyItem(partial: Partial<UpstreamKeyItem> = {}): UpstreamKeyItem {
  return {
    id: 1,
    name: 'key-a',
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

function modelRow(partial: Partial<AiModelFormValues['models'][number]> = {}) {
  return {
    model: 'gpt-4o',
    mappings: ['gpt-4o'],
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', method: 'POST', path: '/v1/messages' }],
    ...partial,
  } as unknown as AiModelFormValues['models'][number];
}

function values(
  models: AiModelFormValues['models'] = [modelRow()],
  overrides: Partial<AiModelFormValues> = {},
): AiModelFormValues {
  return {
    name: '演示集群',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com/v1',
    auth: 'auto',
    models,
    ...overrides,
  } as AiModelFormValues;
}

function rowView(partial: Partial<ClusterRowView> = {}): ClusterRowView {
  return {
    index: 0,
    model: 'gpt-4o',
    modelLabel: 'gpt-4o',
    enabled: true,
    effectiveType: 'chat',
    typeShort: '对话',
    typeInherited: false,
    mappings: ['gpt-4o'],
    mappingCount: 1,
    mappingPreview: 'gpt-4o',
    mappingTitle: 'gpt-4o',
    endpoints: {
      count: 1,
      empty: false,
      lead: '',
      chips: [],
      more: 0,
      getSuffix: '',
      text: 'Anthropic · /v1/messages',
      title: 'Anthropic · POST /v1/messages',
    },
    endpointsInherited: false,
    endpointsAutoText: '',
    pricingSource: 'none',
    pricingLabel: '未计费',
    pricingSummary: '未计费',
    pricingAllZero: false,
    errorCount: 0,
    errorTexts: [],
    ...partial,
  };
}

function makeTest(partial: Partial<ModelTestState> = {}): ModelTestState {
  return {
    testing: true,
    targetIndex: 0,
    result: null,
    warnings: [],
    error: null,
    testedAt: null,
    run: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
    close: vi.fn(),
    ...partial,
  };
}

function makeEditor(
  options: {
    test?: ModelTestState;
    rows?: ClusterRowView[];
    formValues?: AiModelFormValues;
    saving?: boolean;
    hasEnabledKey?: boolean;
  } = {},
): ClusterEditor {
  return {
    values: options.formValues ?? values(),
    rows: options.rows ?? [rowView()],
    keys: {
      data: { max: 10, count: 1, enabledCount: 1, items: [keyItem()] },
      mutating: false,
    },
    test: options.test ?? makeTest(),
    saving: options.saving ?? false,
    hasEnabledKey: options.hasEnabledKey ?? true,
    drawer: { open: vi.fn() },
    goToField: vi.fn(),
  } as unknown as ClusterEditor;
}

describe('ModelTestDialog · 目标摘要', () => {
  it('显示模型/类型/启用状态、接口与第一个启用密钥、端点逐条与加载态', () => {
    render(<ModelTestDialog editor={makeEditor()} />);
    expect(screen.getByRole('heading', { name: '测试连接' })).toBeInTheDocument();
    expect(screen.getByText('使用当前表单值，不会保存。')).toBeInTheDocument();
    expect(screen.getByTestId('model-test-target-model').textContent).toBe('gpt-4o');
    expect(screen.getByTestId('model-test-target-model').parentElement?.textContent).toContain(
      '（对话）· 启用',
    );
    expect(screen.getByTestId('model-test-target-interface').textContent).toBe(
      '接口：api.example.com/v1 · 鉴权：自动 · 密钥：第一个启用（key-a）',
    );
    expect(screen.getByTestId('model-test-target-endpoints').textContent).toContain(
      '端点 1/1：Anthropic · POST /v1/messages',
    );
    expect(screen.getByText('正在测试…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeDisabled();
  });

  it('停用模型显示提示，auth=none 显示无需密钥，明文掩码不出现', () => {
    const editor = makeEditor({
      rows: [rowView({ enabled: false })],
      formValues: values([modelRow({ enabled: false })], { auth: 'none' }),
    });
    render(<ModelTestDialog editor={editor} />);
    expect(screen.getByText('停用，网关不会使用它。')).toBeInTheDocument();
    expect(screen.getByTestId('model-test-target-interface').textContent).toContain(
      '鉴权：无需鉴权 · 密钥：无需密钥',
    );
    expect(document.body.textContent).not.toContain('sk-…a1b2');
  });
});

describe('ModelTestDialog · 结果', () => {
  it('成功显示连接成功、HTTP/延迟、逐端点结果与 warnings', () => {
    const editor = makeEditor({
      test: makeTest({
        testing: false,
        testedAt: '10:32',
        result: {
          ok: true,
          model: 'gpt-4o',
          status: 200,
          latencyMs: 320,
          results: [
            {
              label: 'Anthropic',
              type: 'anthropic',
              method: 'POST',
              path: '/v1/messages',
              status: 200,
              latencyMs: 180,
            },
          ],
        },
        warnings: ['模型返回了额外字段'],
      }),
    });
    render(<ModelTestDialog editor={editor} />);
    expect(screen.getByText('连接成功')).toBeInTheDocument();
    expect(screen.getByText('HTTP 200 · 320ms')).toBeInTheDocument();
    expect(screen.getByText('测试于 10:32')).toBeInTheDocument();
    const endpoint = screen.getByTestId('test-endpoint-result-0');
    expect(endpoint.textContent).toContain('端点 1/1：');
    expect(endpoint.textContent).toContain('Anthropic');
    expect(endpoint.textContent).toContain('POST /v1/messages');
    expect(endpoint.textContent).toContain('HTTP 200 · 180ms');
    expect(screen.getByText('模型返回了额外字段')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).not.toBeDisabled();
  });
});

describe('ModelTestDialog · 错误与操作', () => {
  it('失败结果与 hook 错误都以 role=alert 展示可读原因', () => {
    const { unmount } = render(
      <ModelTestDialog
        editor={makeEditor({
          test: makeTest({
            testing: false,
            result: { ok: false, status: 502, latencyMs: 90, results: [] },
          }),
        })}
      />,
    );
    expect(screen.getByText('连接失败')).toBeInTheDocument();
    expect(screen.getByText('HTTP 502 · 90ms')).toBeInTheDocument();
    unmount();

    render(
      <ModelTestDialog
        editor={makeEditor({ test: makeTest({ testing: false, error: '上游超时' }) })}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('连接失败：上游超时');
  });

  it('重试与关闭调用 hook；关闭不保留结果', () => {
    const test = makeTest({ testing: false, error: '失败' });
    render(<ModelTestDialog editor={makeEditor({ test })} />);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(test.retry).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('model-test-close'));
    expect(test.close).toHaveBeenCalled();
  });
});

describe('ModelTestDialog · 阻断态', () => {
  it('缺 baseUrl 打开即阻断、不请求，可去基础信息', () => {
    const test = makeTest();
    const editor = makeEditor({
      test,
      formValues: values([modelRow()], { baseUrl: '' }),
    });
    render(<ModelTestDialog editor={editor} />);
    expect(screen.getByTestId('model-test-blocked')).toHaveTextContent('先填写接口地址。');
    expect(test.retry).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '重试' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '去基础信息' }));
    expect(test.close).toHaveBeenCalled();
    expect(editor.goToField).toHaveBeenCalledWith('baseUrl');
  });

  it('视频/无端点阻断提供编辑模型入口', () => {
    const test = makeTest();
    const editor = makeEditor({
      test,
      rows: [rowView({ effectiveType: 'video', typeShort: '视频' })],
      formValues: values([modelRow({ type: 'video' })]),
    });
    render(<ModelTestDialog editor={editor} />);
    expect(screen.getByTestId('model-test-blocked')).toHaveTextContent(
      '视频不支持测试，用 /v1/videos 创建任务验证。',
    );
    fireEvent.click(screen.getByRole('button', { name: '编辑模型' }));
    expect(test.close).toHaveBeenCalled();
    expect(editor.drawer.open).toHaveBeenCalledWith({ index: 0, mode: 'edit', section: 'basic' });
  });
});

describe('ModelTestDialog · TTS 默认地址', () => {
  it('纯 TTS 可默认地址 provider 空 baseUrl 不阻断并显示默认 host', () => {
    const test = makeTest({ testing: false });
    const editor = makeEditor({
      test,
      rows: [rowView({ effectiveType: 'tts', typeShort: '语音' })],
      formValues: values([modelRow({ type: 'tts' })], {
        modelType: 'tts',
        baseUrl: '',
        tts: { provider: 'openai' },
      }),
    });
    render(<ModelTestDialog editor={editor} />);
    expect(screen.queryByTestId('model-test-blocked')).toBeNull();
    expect(screen.getByTestId('model-test-target-interface').textContent).toContain(
      'api.openai.com',
    );
    expect(screen.getByRole('button', { name: '重试' })).not.toBeDisabled();
  });
});
