import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { McpToolTestCallDialog } from '@/components/mcp/tool-test-call-dialog';
import type { ToolEntry } from '@/components/mcp/tools-model';

const apiMocks = vi.hoisted(() => ({ testCallMcpServer: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

const schema = {
  type: 'object',
  required: ['q'],
  properties: { q: { type: 'string', title: '查询' } },
};

function tool(partial: Partial<ToolEntry> = {}): ToolEntry {
  return {
    name: 'get_user',
    title: 'get_user',
    label: 'get_user',
    description: '',
    category: 'content',
    permission: 'read',
    risk: '',
    riskKind: '',
    riskNotes: '',
    scopes: [],
    mcpExposed: true,
    defaultEnabled: false,
    enabled: true,
    available: true,
    dependencyAvailable: true,
    unavailableReason: '',
    lastUsedAt: '',
    settingsHash: '',
    inputSchema: schema,
    annotations: { readOnlyHint: true },
    ...partial,
  };
}

function renderDialog(entry: ToolEntry) {
  return renderWithProviders(
    <McpToolTestCallDialog
      open
      onOpenChange={() => {}}
      endpoint={{ type: 'server', id: 2, name: 'GitHub MCP' }}
      tool={entry}
      serverEnabled
    />,
  );
}

function success(result: unknown, partial: Record<string, unknown> = {}) {
  return {
    data: {
      ok: true,
      tool: { name: 'get_user', originalName: 'get_user' },
      durationMs: 12,
      result,
      resultChars: 5,
      truncated: false,
      ...partial,
    },
  };
}

describe('MCP 工具试调用', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('validates required parameters before calling', async () => {
    const user = userEvent.setup();
    renderDialog(tool());
    await user.click(screen.getByRole('button', { name: '执行调用' }));
    expect(await screen.findByText('该字段为必填项')).toBeInTheDocument();
    expect(apiMocks.testCallMcpServer).not.toHaveBeenCalled();
  });
});

describe('MCP 工具试调用 · 只读调用', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls a declared read-only tool without confirmation and renders text safely', async () => {
    const user = userEvent.setup();
    apiMocks.testCallMcpServer.mockResolvedValue(
      success('<img src=x onerror="window.__xss=1"><script>alert(1)</script>', {
        resultChars: 50,
      }),
    );
    const { container } = renderDialog(tool());
    await user.type(screen.getByLabelText('查询'), 'hello');
    await user.click(screen.getByRole('button', { name: '执行调用' }));

    await waitFor(() =>
      expect(apiMocks.testCallMcpServer).toHaveBeenCalledWith(2, {
        tool: 'get_user',
        arguments: { q: 'hello' },
        timeoutMs: 60000,
      }),
    );
    expect(await screen.findByText('调用成功')).toBeInTheDocument();
    const dialog = container.ownerDocument.querySelector('[data-testid="dialog-mcp-test-call"]');
    expect(dialog?.querySelector('img')).toBeNull();
    expect(dialog?.querySelector('script')).toBeNull();
    const pre = dialog?.querySelector('pre[aria-label="调用结果"]');
    expect(pre).not.toBeNull();
    expect(pre).toHaveTextContent('<img src=x onerror="window.__xss=1">');
    expect(pre).toHaveAttribute('tabindex', '0');
  });
});

describe('MCP 工具试调用 · 确认与错误', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requires confirmation for a tool that is not declared read-only', async () => {
    const user = userEvent.setup();
    apiMocks.testCallMcpServer.mockResolvedValue(success('ok'));
    renderDialog(tool({ annotations: { readOnlyHint: false } }));
    await user.type(screen.getByLabelText('查询'), 'hello');
    await user.click(screen.getByRole('button', { name: '执行调用' }));

    const confirm = await screen.findByRole('alertdialog');
    expect(apiMocks.testCallMcpServer).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: '取消' }));
    expect(apiMocks.testCallMcpServer).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '执行调用' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: '确认执行' }),
    );
    await waitFor(() =>
      expect(apiMocks.testCallMcpServer).toHaveBeenCalledWith(2, {
        tool: 'get_user',
        arguments: { q: 'hello' },
        timeoutMs: 60000,
        confirm: true,
      }),
    );
  });

  it('shows timeout and truncation copy', async () => {
    const user = userEvent.setup();
    apiMocks.testCallMcpServer.mockResolvedValueOnce({
      data: { ok: false, errorCode: 'timeout', durationMs: 30 },
    });
    const first = renderDialog(tool());
    await user.type(screen.getByLabelText('查询'), 'slow');
    await user.click(screen.getByRole('button', { name: '执行调用' }));
    expect(await screen.findByText('调用超时')).toBeInTheDocument();
    expect(screen.getByText('上游在 60 秒内未返回；可调大超时后重试。')).toBeInTheDocument();
    first.unmount();

    apiMocks.testCallMcpServer.mockResolvedValueOnce(
      success('x', { truncated: true, resultChars: 100 }),
    );
    renderDialog(tool());
    await user.type(screen.getByLabelText('查询'), 'big');
    await user.click(screen.getByRole('button', { name: '执行调用' }));
    expect(await screen.findByText('调用成功（结果已截断）')).toBeInTheDocument();
    expect(screen.getByText('仅显示前 100 字符；完整结果不会保存。')).toBeInTheDocument();
    expect(screen.getByText('原结果 100 字符')).toBeInTheDocument();
  });
});

describe('MCP 工具试调用 · 端点限制', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unsupported endpoints and explains disabled servers', async () => {
    renderWithProviders(
      <McpToolTestCallDialog
        open
        onOpenChange={() => {}}
        endpoint={{ type: 'aggregation', id: 9, name: '聚合' }}
        tool={tool()}
        serverEnabled={false}
      />,
    );
    expect(screen.getByText('该端点暂不支持试调用。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '执行调用' })).toBeDisabled();
  });
});
