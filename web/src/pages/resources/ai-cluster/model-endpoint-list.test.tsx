import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import { ModelEndpointList } from './model-endpoint-list';
import type { DrawerTarget } from './types';
import type { ClusterEditor } from './use-cluster-editor';
import { useModelDrawer } from './use-model-drawer';

const OPEN_TARGET: DrawerTarget = { index: 0, mode: 'edit' };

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
    model: 'up-a',
    mappings: ['alias-a'],
    enabled: true,
    type: 'chat',
    endpoints: [endpoint('Anthropic', 'anthropic', '/v1/messages')],
    pricing: {
      configured: false,
      stored: false,
      mode: 'usage',
      expression: '',
      input: '',
      output: '',
      cacheWrite: '',
      cacheRead: '',
      request: '',
      multiplier: '1',
      unit: 'tokens',
      unitSize: '1000000',
      unitPrice: '',
    },
    budget: {
      enabled: false,
      dailyTokens: '',
      monthlyTokens: '',
      dailyCost: '',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'reject',
    },
    ...partial,
  };
}

function formValues(models: AiModelRowValues[] = [row()], modelType = 'chat'): AiModelFormValues {
  return {
    name: '演示集群',
    description: '',
    enabled: true,
    modelType: modelType as AiModelFormValues['modelType'],
    baseUrl: 'https://api.example.com',
    models,
    auth: 'auto',
    thinkingPolicy: 'auto',
  };
}

function Harness({
  values,
  resourceType = 'chat',
}: {
  values: AiModelFormValues;
  resourceType?: string;
}) {
  const drawer = useModelDrawer({ form: {} as never, values, resourceType });
  const editor = { drawer, values } as unknown as ClusterEditor;
  return (
    <>
      <button type="button" data-testid="open-drawer" onClick={() => drawer.open(OPEN_TARGET)}>
        打开
      </button>
      <ModelEndpointList editor={editor} />
      <output data-testid="draft-endpoints">{JSON.stringify(drawer.draft?.endpoints ?? [])}</output>
      <output data-testid="endpoint-texts">{JSON.stringify(drawer.endpointTexts)}</output>
    </>
  );
}

function input(testId: string): HTMLInputElement {
  return screen.getByTestId(testId) as HTMLInputElement;
}

function open(): void {
  fireEvent.click(screen.getByTestId('open-drawer'));
}

function changeJson(index: number, value: string): void {
  fireEvent.change(input(`drawer-endpoint-json-${index}`), { target: { value } });
}

describe('ModelEndpointList · 两列', () => {
  it('每行只有名称与单行 JSON 两个输入，seed 省略可推导 type', () => {
    render(<Harness values={formValues()} />);
    open();
    const listRow = screen.getByTestId('drawer-endpoint-row-0');
    expect(listRow.querySelectorAll('input')).toHaveLength(2);
    expect(input('drawer-endpoint-name-0').value).toBe('Anthropic');
    expect(input('drawer-endpoint-json-0').value).toBe('{"path":"/v1/messages","method":"POST"}');
    expect(screen.getByTestId('drawer-endpoint-remove-0')).not.toBeDisabled();
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain('1/16');
    expect(screen.queryByTestId('drawer-endpoint-preview')).toBeNull();
    expect(screen.queryByTestId('drawer-endpoint-type-0')).toBeNull();
  });
});

describe('ModelEndpointList · 预设全量', () => {
  it('内置预设全量 11 种，不兼容项禁用并标注', () => {
    render(<Harness values={formValues()} />);
    open();
    const select = screen.getByTestId('drawer-endpoint-add-type') as HTMLSelectElement;
    const options = Array.from(select.options);
    expect(options).toHaveLength(11);
    expect(options.map((option) => option.value)).toEqual([
      'openai',
      'openai-response',
      'openai-response-compact',
      'anthropic',
      'embeddings',
      'jina-rerank',
      'audio-speech',
      'audio-transcription',
      'image-generation',
      'openai-video',
      'moderation',
    ]);
    const embeddings = options.find((option) => option.value === 'embeddings');
    expect(embeddings?.disabled).toBe(true);
    expect(embeddings?.textContent).toContain('不兼容');
    const anthropic = options.find((option) => option.value === 'anthropic');
    expect(anthropic?.disabled).toBe(true);
    expect(anthropic?.textContent).toContain('已添加');
  });
});

describe('ModelEndpointList · 添加与默认端点', () => {
  it('内置预设新增带显式 type，名称按短名生成', () => {
    render(<Harness values={formValues()} />);
    open();
    fireEvent.change(screen.getByTestId('drawer-endpoint-add-type'), {
      target: { value: 'openai' },
    });
    fireEvent.click(screen.getByTestId('drawer-endpoint-add'));
    expect(input('drawer-endpoint-name-1').value).toBe('Chat');
    expect(input('drawer-endpoint-json-1').value).toBe(
      '{"path":"/v1/chat/completions","method":"POST","type":"openai"}',
    );
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain('2/16');
    expect(screen.getByTestId('draft-endpoints').textContent).toContain('/v1/chat/completions');
  });

  it('使用默认端点前确认替换数量', async () => {
    render(<Harness values={formValues()} />);
    open();
    fireEvent.change(screen.getByTestId('drawer-endpoint-add-type'), {
      target: { value: 'openai' },
    });
    fireEvent.click(screen.getByTestId('drawer-endpoint-add'));
    fireEvent.click(screen.getByTestId('drawer-endpoint-default'));
    expect(screen.getByText('替换当前 2 条端点？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '替换' }));
    await waitFor(() =>
      expect(input('drawer-endpoint-json-0').value).toBe(
        '{"path":"/v1/messages","method":"POST","type":"anthropic"}',
      ),
    );
    expect(screen.queryByTestId('drawer-endpoint-row-1')).toBeNull();
  });
});

describe('ModelEndpointList · JSON 解析与错误定位', () => {
  it('自定义 path + 显式 type 可保存；无后缀无 type 报错并保留上次有效值', () => {
    render(<Harness values={formValues()} />);
    open();
    changeJson(0, '{"path":"/custom/chat","method":"POST","type":"anthropic"}');
    expect(screen.queryByTestId('drawer-endpoint-error-0')).toBeNull();
    expect(screen.getByTestId('draft-endpoints').textContent).toContain('/custom/chat');

    changeJson(0, '{"path":"/custom/chat"}');
    expect(screen.getByTestId('drawer-endpoint-error-0').textContent).toBe(
      '无法从路径识别类型，请在 JSON 中补充 type。',
    );
    expect(input('drawer-endpoint-json-0').value).toBe('{"path":"/custom/chat"}');
    expect(screen.getByTestId('draft-endpoints').textContent).toContain('/custom/chat');
  });

  it('多余键与非法 method 定位到 JSON', () => {
    render(<Harness values={formValues()} />);
    open();
    changeJson(0, '{"path":"/v1/messages","method":"POST","name":"x"}');
    expect(screen.getByTestId('drawer-endpoint-error-0').textContent).toBe(
      'JSON 只支持 path、method 与 type。',
    );
    changeJson(0, '{"path":"/v1/messages","method":"PUT"}');
    expect(screen.getByTestId('drawer-endpoint-error-0').textContent).toBe(
      'method 仅支持 GET 或 POST。',
    );
  });

  it('有效类型模型内重复提示', () => {
    render(<Harness values={formValues()} />);
    open();
    fireEvent.change(screen.getByTestId('drawer-endpoint-add-type'), {
      target: { value: 'openai' },
    });
    fireEvent.click(screen.getByTestId('drawer-endpoint-add'));
    changeJson(1, '{"path":"/v1/messages","method":"POST","type":"anthropic"}');
    expect(screen.getByTestId('drawer-endpoint-error-1').textContent).toBe(
      '端点类型重复：anthropic。',
    );
  });
});

describe('ModelEndpointList · 数量与删除', () => {
  it('chat 17 条提示上限且不可再添加', () => {
    const many = Array.from({ length: 17 }, (_, index) =>
      endpoint(`E${index}`, 'anthropic', `/v1/messages/${index}`),
    );
    render(<Harness values={formValues([row({ endpoints: many })])} />);
    open();
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain(
      '对话模型最多 16 条端点。',
    );
    expect(screen.getByTestId('drawer-endpoint-add')).toBeDisabled();
    expect(screen.getByTestId('drawer-endpoint-remove-1')).not.toBeDisabled();
  });

  it('非对话只能 1 条且添加禁用', () => {
    const embedding = row({
      type: 'embedding',
      endpoints: [
        endpoint('Embeddings', 'embeddings', '/v1/embeddings'),
        endpoint('Embeddings 2', 'embeddings', '/v1/embeddings/2'),
      ],
    });
    render(<Harness values={formValues([embedding])} />);
    open();
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain(
      '非对话模型只能有 1 条端点。',
    );
    expect(screen.getByTestId('drawer-endpoint-add')).toBeDisabled();
    expect(screen.getByTestId('drawer-endpoint-add').getAttribute('title')).toBe(
      '非对话模型只能有 1 条端点。',
    );
  });

  it('空端点不报错，显示自动默认并可恢复默认', () => {
    render(<Harness values={formValues([row({ endpoints: [] })])} />);
    open();
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain(
      '未配置端点，将自动使用：Anthropic /v1/messages。',
    );
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain('未配置 · 自动');
    expect(screen.queryByTestId('drawer-endpoint-json-0')).toBeNull();
    fireEvent.click(screen.getByTestId('drawer-endpoint-empty-default'));
    expect(input('drawer-endpoint-json-0')).toBeTruthy();
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain('1/16');
  });

  it('删除最后 1 条端点后回到自动默认', () => {
    render(<Harness values={formValues()} />);
    open();
    fireEvent.click(screen.getByTestId('drawer-endpoint-remove-0'));
    expect(screen.queryByTestId('drawer-endpoint-row-0')).toBeNull();
    expect(screen.getByTestId('drawer-endpoint-list').textContent).toContain(
      '未配置端点，将自动使用：Anthropic /v1/messages。',
    );
  });
});
