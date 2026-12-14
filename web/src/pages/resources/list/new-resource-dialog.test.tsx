import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { NewResourceDialog } from './new-resource-dialog';

const apiMocks = vi.hoisted(() => ({
  createResource: vi.fn(),
  importResource: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function dialogTitle(): string {
  return screen.getByRole('dialog').textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.createResource.mockResolvedValue({ resource: { id: 7 } });
});

describe('NewResourceDialog · 类型页固定类型创建', () => {
  it('TVBox 页直接以固定 kind 打开，不显示资源类型选择器', () => {
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="tvbox_json" />);
    expect(dialogTitle()).toContain('新建 TVBox');
    expect(dialogTitle()).toContain('资源类型创建后不可更改');
    expect(screen.queryByTestId('field-kind')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: '资源类型' })).toBeNull();
    expect(screen.queryByTestId('field-ruleType')).toBeNull();
    expect(screen.getByTestId('field-name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建并编辑' })).toBeInTheDocument();
  });

  it('规则页保留规则子类型选择（不是资源类型选择）', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="rules" />);
    expect(dialogTitle()).toContain('新建规则');
    expect(screen.queryByTestId('field-kind')).toBeNull();
    const group = screen.getByRole('radiogroup', { name: '规则子类型' });
    expect(group).toBeInTheDocument();
    expect(screen.getByTestId('field-ruleType-proxy')).toBeInTheDocument();
    expect(screen.getByTestId('field-ruleType-replace')).toBeInTheDocument();
    expect(screen.getByTestId('field-ruleType-toc')).toBeInTheDocument();

    await user.type(screen.getByTestId('field-name'), '我的净化规则');
    await user.click(screen.getByTestId('field-ruleType-replace'));
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    expect(apiMocks.createResource).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rules', ruleType: 'replace', name: '我的净化规则' }),
    );
  });
});

describe('NewResourceDialog · 类型内参数', () => {
  it('代理规则显示行为/输出格式类型内字段，净化/目录不显示', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="rules" />);

    expect(screen.getByTestId('field-behavior')).toBeInTheDocument();
    expect(screen.getByTestId('field-format')).toBeInTheDocument();

    await user.click(screen.getByTestId('field-ruleType-toc'));
    expect(screen.queryByTestId('field-behavior')).toBeNull();
    expect(screen.queryByTestId('field-format')).toBeNull();

    await user.click(screen.getByTestId('field-ruleType-proxy'));
    expect(screen.getByTestId('field-behavior')).toBeInTheDocument();
    expect(screen.getByTestId('field-format')).toBeInTheDocument();
  });

  it('代理规则提交时带上行为与输出格式', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="rules" />);
    await user.type(screen.getByTestId('field-name'), '我的代理规则');
    await user.selectOptions(screen.getByTestId('field-behavior'), 'domain');
    await user.selectOptions(screen.getByTestId('field-format'), 'yaml');
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    expect(apiMocks.createResource).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rules',
        ruleType: 'proxy',
        behavior: 'domain',
        format: 'yaml',
        name: '我的代理规则',
      }),
    );
  });
});

describe('NewResourceDialog · 固定 kind 提交', () => {
  it('提交时使用页面固定的 kind，而不是通过 UI 选择', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="raw" />);
    expect(dialogTitle()).toContain('新建通用');
    expect(dialogTitle()).not.toContain('新建通用文件');
    await user.type(screen.getByTestId('field-name'), '我的通用配置');
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    expect(apiMocks.createResource).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'raw', name: '我的通用配置' }),
    );
    expect(apiMocks.importResource).not.toHaveBeenCalled();
  });

  it('OPML 页隐藏第三方链接，按钮为「创建并编辑 OPML」且提交空来源', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="opml" />);
    expect(dialogTitle()).toContain('新建 OPML');
    expect(screen.queryByTestId('field-sourceUrl')).toBeNull();
    expect(screen.queryByTestId('field-ruleType')).toBeNull();

    await user.type(screen.getByTestId('field-name'), '我的订阅清单');
    await user.click(screen.getByRole('button', { name: '创建并编辑 OPML' }));
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    expect(apiMocks.createResource).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'opml', name: '我的订阅清单', sourceUrl: '' }),
    );
    expect(apiMocks.importResource).not.toHaveBeenCalled();
  });
});

describe('NewResourceDialog · 第三方链接导入预览', () => {
  it('TVBox 页填写第三方链接：导入预览与创建 body 都不带空 ruleType', async () => {
    const user = userEvent.setup();
    apiMocks.importResource.mockResolvedValue({
      data: { content: '{"sites":[]}', warnings: [] },
    });
    apiMocks.createResource.mockResolvedValue({
      data: { resource: { id: 9 }, warnings: [] },
    });
    renderWithProviders(<NewResourceDialog open onOpenChange={() => {}} kind="tvbox_json" />);
    await user.type(screen.getByTestId('field-name'), '我的 TVBox');
    await user.type(screen.getByTestId('field-sourceUrl'), 'https://example.com/tvbox.json');
    await user.click(screen.getByRole('button', { name: '创建并编辑' }));

    await waitFor(() => expect(apiMocks.importResource).toHaveBeenCalledTimes(1));
    expect(apiMocks.importResource).toHaveBeenCalledWith({
      url: 'https://example.com/tvbox.json',
      kind: 'tvbox_json',
    });
    await waitFor(() => expect(apiMocks.createResource).toHaveBeenCalledTimes(1));
    const body = apiMocks.createResource.mock.calls[0][0];
    expect(body).toMatchObject({
      kind: 'tvbox_json',
      name: '我的 TVBox',
      content: '{"sites":[]}',
    });
    expect(body).not.toHaveProperty('ruleType');
    expect(body).not.toHaveProperty('behavior');
    expect(body).not.toHaveProperty('format');
  });
});
