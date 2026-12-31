import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { outputReadings: vi.fn(), outputList: vi.fn(), outputGet: vi.fn() },
}));

import { OutputReadings } from './output-readings';

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('OutputReadings 标题 id 方案（Phase 4 批 6）', () => {
  it('同页多实例未传 labelledBy：各自 useId 生成标题 id 且不重复、section 指向各自标题', () => {
    const { container } = wrap(
      <>
        <OutputReadings outputId={1} enabled={false} definition={{}} />
        <OutputReadings outputId={2} enabled={false} definition={{}} />
      </>,
    );
    const titles = [...container.querySelectorAll('h3')].filter(
      (node) => node.textContent === '读数',
    );
    expect(titles).toHaveLength(2);
    expect(titles[0].id).not.toBe(titles[1].id);
    expect(titles[0].id).not.toBe('output-readings-title');
    const sections = [...container.querySelectorAll('[data-testid="output-readings"]')];
    expect(sections).toHaveLength(2);
    expect(sections[0].getAttribute('aria-labelledby')).toBe(titles[0].id);
    expect(sections[1].getAttribute('aria-labelledby')).toBe(titles[1].id);
    expect(container.querySelector('[id="output-readings-title"]')).toBeNull();
  });

  it('传入 labelledBy：不渲染内部 h3「读数」，section 指向外部卡标题 id', () => {
    const { container } = wrap(
      <div>
        <h3 id="widget-title-1">看板一</h3>
        <OutputReadings outputId={1} enabled={false} definition={{}} labelledBy="widget-title-1" />
      </div>,
    );
    expect(container.querySelectorAll('h3')).toHaveLength(1);
    const section = container.querySelector('[data-testid="output-readings"]');
    expect(section?.getAttribute('aria-labelledby')).toBe('widget-title-1');
    expect(container.querySelector('h3')?.textContent).toBe('看板一');
  });
});
