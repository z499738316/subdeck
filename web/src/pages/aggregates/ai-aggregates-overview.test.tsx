import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import { AiAggregatesOverview } from './ai-aggregates-overview';

function entry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'gpt-4o';
  return { model, mappings: [model], enabled: true, type: 'chat', ...partial };
}

function aiResource(id: number, models: AiModelEntry[]): Resource {
  return {
    id,
    slug: `ai-${id}`,
    name: `AI 资源 ${id}`,
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 0,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: {
      protocol: 'openai',
      endpoints: [],
      baseUrl: 'https://api.example.com',
      model: models[0]?.model ?? '',
      models,
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'bearer',
      thinkingPolicy: 'auto',
      hasKey: true,
      budget: {},
      pricing: {},
    },
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
  } as unknown as Resource;
}

function target(resourceId: number, model: string, type: string, mapping = model) {
  return { resourceId, model, type, mapping, priority: 10, weight: 10 };
}

function aiAggregate(
  id: number,
  targets: ReturnType<typeof target>[],
  mode = 'primary_backup',
): Aggregate {
  return {
    id,
    slug: `ai-${id}`,
    name: `AI 聚合 ${id}`,
    kind: 'ai',
    collection: 'default',
    config: { mode, scene: 'all', targets },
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
    publicPath: `/ai/ai-${id}`,
    stats: { hasAccessToken: true },
  };
}

const resources = [
  aiResource(1, [
    entry({ model: 'gpt-4o', mappings: ['gpt-4o', 'chat-fast'], type: 'chat' }),
    entry({ model: 'text-embedding-3', mappings: ['emb-small'], type: 'embedding' }),
  ]),
  aiResource(2, [
    entry({ model: 'gpt-4o', mappings: ['gpt-4o'], type: 'chat' }),
    entry({ model: 'tts-1', mappings: ['tts-1'], type: 'tts' }),
  ]),
];

const aggregates = [
  aiAggregate(11, [
    target(1, 'gpt-4o', 'chat', 'gpt-4o'),
    target(1, 'text-embedding-3', 'embedding', 'emb-small'),
  ]),
  aiAggregate(
    12,
    [target(2, 'gpt-4o', 'chat', 'gpt-4o'), target(2, 'tts-1', 'tts', 'tts-1')],
    'regular',
  ),
];

describe('AI 聚合概览面板', () => {
  it('aggregates all AI aggregates into four readings and type coverage', () => {
    render(<AiAggregatesOverview aggregates={aggregates} resources={resources} />);
    const panel = screen.getByTestId('ai-aggregates-overview');
    expect(panel.textContent).toContain('概览');
    expect(panel.textContent).toContain('覆盖：');
    expect(withinTestId(panel, 'ai-overview-count').textContent).toBe('2');
    expect(withinTestId(panel, 'ai-overview-targets').textContent).toBe('4');
    // 方案 B：对外名按有效目标 mapping 跨聚合去重（gpt-4o、emb-small、tts-1）。
    expect(withinTestId(panel, 'ai-overview-names').textContent).toBe('3');
    expect(withinTestId(panel, 'ai-overview-health').textContent).toBe('4/4');
    expect(panel.textContent).toContain('覆盖：对话 2 · 向量 1 · 语音合成 1');
  });

  it('limits coverage to four types and adds 等 N 类 with a full title', () => {
    const many = aiAggregate(13, [
      target(1, 'gpt-4o', 'chat', 'gpt-4o'),
      target(1, 'text-embedding-3', 'embedding', 'emb-small'),
      target(1, 'rerank-x', 'rerank', 'rerank-x'),
      target(1, 'tts-1', 'tts', 'tts-1'),
      target(1, 'asr-1', 'asr', 'asr-1'),
      target(1, 'image-1', 'image', 'image-1'),
    ]);
    render(<AiAggregatesOverview aggregates={[many]} resources={[]} />);
    const panel = screen.getByTestId('ai-aggregates-overview');
    expect(panel.textContent).toContain('覆盖：对话 1 · 向量 1 · 重排 1 · 语音合成 1 等 2 类');
    expect(panel.querySelector('[title*="图像 1"]')).not.toBeNull();
  });
});

describe('AI 聚合概览状态', () => {
  it('shows — for targets/names/health while resources are loading', () => {
    render(
      <AiAggregatesOverview
        aggregates={aggregates}
        resources={null}
        resourcesState={{ loading: true, error: false, retry: () => undefined }}
      />,
    );
    const panel = screen.getByTestId('ai-aggregates-overview');
    expect(withinTestId(panel, 'ai-overview-targets').textContent).toBe('—');
    expect(withinTestId(panel, 'ai-overview-names').textContent).toBe('—');
    expect(withinTestId(panel, 'ai-overview-health').textContent).toBe('—');
    expect(withinTestId(panel, 'ai-overview-targets').getAttribute('title')).toBe('模型资源加载中');
    expect(withinTestId(panel, 'ai-overview-count').textContent).toBe('2');
  });

  it('labels the resource failure reason instead of showing fake zeroes', () => {
    render(
      <AiAggregatesOverview
        aggregates={aggregates}
        resources={null}
        resourcesState={{ loading: false, error: true, retry: () => undefined }}
      />,
    );
    const panel = screen.getByTestId('ai-aggregates-overview');
    expect(withinTestId(panel, 'ai-overview-health').getAttribute('title')).toBe(
      '模型资源加载失败',
    );
    expect(withinTestId(panel, 'ai-overview-names').textContent).toBe('—');
  });

  it('renders an equal-height skeleton while the aggregate query is pending', () => {
    render(<AiAggregatesOverview aggregates={[]} loading />);
    const panel = screen.getByTestId('ai-aggregates-overview');
    expect(panel.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByTestId('ai-overview-count')).toBeNull();
  });

  it('renders nothing when there is no AI aggregate', () => {
    render(<AiAggregatesOverview aggregates={[]} resources={resources} />);
    expect(screen.queryByTestId('ai-aggregates-overview')).toBeNull();
  });
});

function withinTestId(panel: HTMLElement, testId: string): HTMLElement {
  const node = panel.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!node) throw new Error(`missing ${testId}`);
  return node;
}
