import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { TokenScopeCell } from '@/components/mcp/token-scope-cell';
import type { McpToken } from '@/components/mcp/types';

function token(partial: Partial<McpToken>): McpToken {
  return {
    id: 1,
    name: 'CI Token',
    profile: 'readonly',
    status: 'active',
    createdAt: '',
    ...partial,
  };
}

describe('Token 工具范围单元格', () => {
  it('explains an empty scope as all currently enabled tools', () => {
    renderWithProviders(<TokenScopeCell token={token({ toolScope: [] })} />);
    expect(screen.getByText('全部启用')).toBeInTheDocument();
    expect(screen.getByText('可调用全部启用的工具')).toBeInTheDocument();
    expect(screen.getByText(/Profile 不适用于外部端点/)).toBeInTheDocument();
  });

  it('shows a count and reveals names in a popover', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TokenScopeCell token={token({ toolScope: ['get__a', 'get__b'] })} />);
    expect(screen.getByText('2 个工具')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '查看 CI Token 的工具范围' }));
    expect(await screen.findByText('get__a')).toBeInTheDocument();
    expect(screen.getByText('get__b')).toBeInTheDocument();
    expect(screen.getByText('共 2 个工具；仅包含创建时选中的工具。')).toBeInTheDocument();
  });

  it('degrades safely when the scope payload is malformed', () => {
    renderWithProviders(
      <TokenScopeCell token={token({ toolScope: 'get__a' as unknown as string[] })} />,
    );
    expect(screen.getByText('未能读取工具范围，暂按全部启用处理')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /查看/ })).toBeNull();
  });
});
