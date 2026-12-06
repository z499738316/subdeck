import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Aggregate, JsonObject } from '@/pages/aggregates/aggregate-types';
import { AiLegacyNote } from './ai-legacy-note';

function aggregate(config: JsonObject, overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 90,
    slug: 'legacy-ai',
    name: '旧聚合',
    kind: 'ai',
    config,
    enabled: true,
    publicPath: '/ai/legacy-ai',
    stats: {},
    ...overrides,
  } as unknown as Aggregate;
}

function noteText(): string {
  return screen.getByTestId('ai-legacy-note').textContent ?? '';
}

describe('AiLegacyNote 显示条件', () => {
  it('无旧键时完全不渲染', () => {
    const view = render(
      <AiLegacyNote
        existing={aggregate({ mode: 'regular', targets: [], scene: 'all' })}
        hasTargets
      />,
    );
    expect(screen.queryByTestId('ai-legacy-note')).toBeNull();
    expect(view.container.textContent).toBe('');
  });

  it('旧键存在时显示只读分区，默认折叠', () => {
    render(
      <AiLegacyNote
        existing={aggregate({ modelIds: [61, 62], strategy: 'weighted' })}
        hasTargets
      />,
    );
    expect(screen.getByRole('heading', { name: '旧版配置（只读）' })).not.toBeNull();
    const details = screen.getByText('展开旧字段').closest('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
  });
});

describe('AiLegacyNote 中文映射', () => {
  it('weighted + failover=false + 旧 scene：显示继承权重、忽略故障转移且不展示旧 scene', () => {
    render(
      <AiLegacyNote
        existing={aggregate({
          modelIds: [61, 62],
          strategy: 'weighted',
          failover: false,
          modelWeights: { 61: 50 },
          scene: 'chat',
        })}
        hasTargets
      />,
    );
    const text = noteText();
    expect(text).toContain('权重 → 常规 · 2 个资源');
    expect(text).toContain('已继承到目标权重');
    expect(text).toContain('旧故障转移关闭已忽略；两种模式都带故障转移。');
    expect(text).not.toContain('旧默认筛选');
    expect(text).not.toContain('对话');
    expect(text).toContain('新保存只写模式与目标；旧字段不再参与路由。');
    expect(text).not.toContain('场景');
    expect(text).not.toMatch(/#\d/);
    expect(text).not.toContain('resourceId');
  });

  it('first 映射主备，normal 映射常规，未知策略显示未知', () => {
    const first = render(
      <AiLegacyNote existing={aggregate({ modelIds: [61], strategy: 'first' })} hasTargets />,
    );
    expect(noteText()).toContain('首个生效 → 主备');
    first.unmount();
    const second = render(
      <AiLegacyNote existing={aggregate({ modelIds: [61], strategy: 'normal' })} hasTargets />,
    );
    expect(noteText()).toContain('常规 → 常规');
    expect(noteText()).toContain('未使用');
    second.unmount();
    render(<AiLegacyNote existing={aggregate({ modelIds: [61], strategy: 'bogus' })} hasTargets />);
    expect(noteText()).toContain('未知策略');
  });

  it('零目标时显示迁移例外 warn，不删除/停用', () => {
    const view = render(
      <AiLegacyNote
        existing={aggregate({ modelIds: [61], strategy: 'first' })}
        hasTargets={false}
      />,
    );
    expect(screen.getByText('旧配置未生成可用目标，请添加目标后保存。')).not.toBeNull();
    view.unmount();
    render(<AiLegacyNote existing={aggregate({ modelIds: [61], strategy: 'first' })} hasTargets />);
    expect(screen.queryByText('旧配置未生成可用目标，请添加目标后保存。')).toBeNull();
  });
});
