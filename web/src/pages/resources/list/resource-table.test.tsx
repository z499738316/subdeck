import { MemoryRouter } from 'react-router-dom';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { ResourceTable } from './resource-table';
import type { ResourceCardHandlers } from './resource-card';

const base: ResourceSummary = {
  id: 1,
  slug: 'demo',
  name: '演示资源',
  kind: 'raw',
  ruleType: '',
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceInterval: 0,
  sourceSyncedAt: '',
  sourceCheckedAt: '',
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: false,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  stats: {},
};

function ttsReconfig(enabled: boolean): ResourceSummary {
  return {
    ...base,
    id: 9,
    name: 'TTS 模型',
    kind: 'ai_model',
    enabled,
    ai: {
      protocol: 'openai',
      endpoints: [],
      baseUrl: 'https://api.example.com',
      model: 'tts-1',
      models: [{ model: 'tts-1', mappings: ['tts-1'], enabled: true, type: 'tts', endpoints: [] }],
      modelType: 'tts',
      typeConfig: {},
      limits: {},
      auth: 'auto',
      thinkingPolicy: 'auto',
      hasKey: true,
      pricing: {},
    },
  } as ResourceSummary;
}

function handlers(): ResourceCardHandlers {
  return {
    onToggle: vi.fn(),
    onDuplicate: vi.fn(),
    onSync: vi.fn(),
    onDelete: vi.fn(),
    onAvailability: vi.fn(),
  };
}

describe('ResourceTable TTS 需重新配置 provider', () => {
  it('状态列显示完整 warn chip，行菜单禁用启用并显示原因', async () => {
    const h = handlers();
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ResourceTable resources={[ttsReconfig(false)]} handlers={h} />
      </MemoryRouter>,
    );
    const table = screen.getByTestId('resource-table');
    expect(table.textContent).toContain('停用 · 需重新配置 provider');
    expect(table.querySelector('table')?.className).toContain('min-w-[70rem]');
    await user.click(within(table).getAllByRole('button', { name: '更多操作：TTS 模型' })[0]);
    const disabledItem = await screen.findByRole('menuitem', {
      name: '启用资源（需先配置 provider）',
    });
    expect(disabledItem).toHaveAttribute('aria-disabled', 'true');
    await user.click(disabledItem);
    expect(h.onToggle).not.toHaveBeenCalled();
  });

  it('残留启用行状态列显示启用 · 需重新配置 provider，行菜单可停用', async () => {
    const h = handlers();
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ResourceTable resources={[ttsReconfig(true)]} handlers={h} />
      </MemoryRouter>,
    );
    const table = screen.getByTestId('resource-table');
    expect(table.textContent).toContain('启用 · 需重新配置 provider');
    await user.click(within(table).getAllByRole('button', { name: '更多操作：TTS 模型' })[0]);
    const stopItem = await screen.findByRole('menuitem', { name: '停用资源' });
    await user.click(stopItem);
    expect(h.onToggle).toHaveBeenCalledTimes(1);
  });
});
