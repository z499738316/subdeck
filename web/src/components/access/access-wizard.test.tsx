import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { copyText } from '@/lib/copy';
import { renderWithProviders } from '@/test/utils';
import { AccessWizard } from './access-wizard';

const apiMocks = vi.hoisted(() => ({
  clientGuide: vi.fn(),
  copyClientGuide: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));

const SECRET = 'secret-token-xyz';
const fullLink = `https://deck.example.com/rules/abc?token=${SECRET}`;

function guide(partial: Record<string, unknown> = {}) {
  return {
    entityType: 'resource',
    entityId: 1,
    entityKind: 'rules',
    name: '规则集',
    enabled: true,
    available: true,
    notice: '',
    clientType: 'mihomo',
    tabLabel: 'mihomo / Nikki',
    scenario: '代理订阅、规则集与整包配置',
    steps: ['打开 mihomo / Nikki。', '粘贴完整地址。'],
    publicPath: '/rules/abc',
    hasAccessToken: true,
    maskedUrl: 'https://deck.example.com/rules/abc?token=****',
    snippetMasked: 'https://deck.example.com/rules/abc?token=****',
    ...partial,
  };
}

function renderWizard() {
  return renderWithProviders(
    <AccessWizard
      open
      onOpenChange={vi.fn()}
      targetType="rules"
      targetId={1}
      targetName="规则集"
      publicPath="/rules/abc"
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  apiMocks.clientGuide.mockResolvedValue({ guide: guide() });
  apiMocks.copyClientGuide.mockImplementation((_type: string, _id: string, kind: string) =>
    Promise.resolve({ kind, value: kind === 'token' ? SECRET : fullLink }),
  );
});

describe('接入向导 · 展示与复制', () => {
  it('展示 5 个向导 tab、步骤和掩码地址，不出现 token 明文', async () => {
    renderWizard();
    expect(await screen.findByText('打开 mihomo / Nikki。')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(5);
    expect(screen.getByRole('tab', { name: 'TVBox' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Legado' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Claude Code / CC Switch' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'FreshRSS / AntennaPod' })).toBeInTheDocument();
    expect(screen.getAllByText(/token=\*\*\*\*/).length).toBeGreaterThan(0);
    expect(screen.queryByText(new RegExp(SECRET))).not.toBeInTheDocument();
    expect(screen.getByText('完整值只进剪贴板，不写页面/存储/日志。')).toBeInTheDocument();
  });

  it('复制完整链接先确认，完整值只进剪贴板', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(await screen.findByTestId('action-copy-guide-link'));
    expect(await screen.findByText('复制完整链接？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() =>
      expect(apiMocks.copyClientGuide).toHaveBeenCalledWith('resource', '1', 'link'),
    );
    expect(copyText).toHaveBeenCalledWith(fullLink);
    expect(screen.queryByText(new RegExp(SECRET))).not.toBeInTheDocument();
  });

  it('复制 token 先确认，页面不保留明文', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(await screen.findByTestId('action-copy-guide-token'));
    expect(await screen.findByText('复制访问密钥？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() =>
      expect(apiMocks.copyClientGuide).toHaveBeenCalledWith('resource', '1', 'token'),
    );
    expect(copyText).toHaveBeenCalledWith(SECRET);
    expect(screen.queryByText(new RegExp(SECRET))).not.toBeInTheDocument();
  });

  it('非主接入 tab 提示当前主接入方式并可切回', async () => {
    const user = userEvent.setup();
    renderWizard();
    await screen.findByText('打开 mihomo / Nikki。');
    await user.click(screen.getByRole('tab', { name: 'TVBox' }));
    expect(screen.getByText('当前对象主接入方式是 mihomo / Nikki，请切换。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '切换到 mihomo / Nikki' }));
    expect(await screen.findByText('打开 mihomo / Nikki。')).toBeInTheDocument();
  });
});

describe('接入向导 · 不可用状态', () => {
  it('无接入方式时展示暂不可直接接入和原因', async () => {
    apiMocks.clientGuide.mockResolvedValue({
      guide: guide({
        available: false,
        clientType: 'claude',
        notice: 'AI 模型资源不直接对外，请先创建 AI 聚合后再接入。',
      }),
    });
    renderWizard();
    expect(await screen.findByText('暂不可直接接入')).toBeInTheDocument();
    expect(
      screen.getByText('AI 模型资源不直接对外，请先创建 AI 聚合后再接入。'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('action-copy-guide-link')).not.toBeInTheDocument();
  });

  it('对象停用时复制按钮禁用并说明原因', async () => {
    apiMocks.clientGuide.mockResolvedValue({ guide: guide({ enabled: false }) });
    renderWizard();
    expect(await screen.findByText(/对象已停用，复制会被拒绝/)).toBeInTheDocument();
    expect(screen.getByTestId('action-copy-guide-link')).toBeDisabled();
  });

  it('加载失败展示错误态并可重试', async () => {
    apiMocks.clientGuide.mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    renderWizard();
    expect(await screen.findByTestId('state-error')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('打开 mihomo / Nikki。')).toBeInTheDocument();
  });
});
