import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { renderWithProviders } from '@/test/utils';
import { ResourcesFilterBar } from './resources-filter-bar';

const aiCounts = {
  all: 0,
  chat: 0,
  embedding: 0,
  rerank: 0,
  tts: 0,
  asr: 0,
  image: 0,
  video: 0,
  moderation: 0,
};

function navGroup(): HTMLElement {
  return screen.getByRole('group', { name: '资源类型筛选' });
}

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-probe">{location.pathname}</span>;
}

describe('ResourceTypeNav', () => {
  it('renders all nine chips without counts when counts is omitted', () => {
    renderWithProviders(<ResourceTypeNav active="mcp" />, { route: '/mcp' });
    expect(within(navGroup()).getAllByRole('button')).toHaveLength(9);
    expect(screen.getByTestId('filter-mcp').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('filter-all').closest('button')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByTestId('filter-mcp').closest('button')?.textContent).toBe('MCP');
    expect(screen.getByTestId('filter-rules').closest('button')?.textContent).toBe('规则');
  });

  it('renders counts and a placeholder for missing keys when counts is provided', () => {
    renderWithProviders(<ResourceTypeNav active="rules" counts={{ all: 12, rules: 0 }} />, {
      route: '/rules',
    });
    expect(screen.getByTestId('filter-all').closest('button')?.textContent).toBe('全部12');
    expect(screen.getByTestId('filter-rules').closest('button')?.textContent).toBe('规则0');
    expect(screen.getByTestId('filter-tvbox_json').closest('button')?.textContent).toBe('TVBox—');
  });

  it('calls onNavigate with the target path when provided', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    renderWithProviders(<ResourceTypeNav active="mcp" onNavigate={onNavigate} />, {
      route: '/mcp',
    });
    await user.click(within(navGroup()).getByRole('button', { name: '规则' }));
    expect(onNavigate).toHaveBeenCalledWith('/rules');
  });

  it('navigates to the chip target by default', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <ResourceTypeNav active="mcp" />
        <LocationProbe />
      </>,
      { route: '/mcp' },
    );
    await user.click(within(navGroup()).getByRole('button', { name: '规则' }));
    expect(screen.getByTestId('location-probe').textContent).toBe('/rules');
  });
});

describe('ResourcesFilterBar', () => {
  it('keeps the rule sub-filters under the shared resource type nav', () => {
    renderWithProviders(
      <ResourcesFilterBar
        filter="rules:proxy"
        aiType="all"
        counts={{ all: 1, rules: 1 }}
        aiCounts={aiCounts}
        onAiTypeChange={vi.fn()}
      />,
      { route: '/rules/proxy' },
    );
    expect(navGroup()).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '规则子类型筛选' })).toBeInTheDocument();
    expect(screen.getByTestId('filter-rules').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('filter-rule-proxy').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
