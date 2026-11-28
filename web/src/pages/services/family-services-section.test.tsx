import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { FamilyServicesSection } from './family-services-section';

const apiMocks = vi.hoisted(() => ({
  familyServices: vi.fn(),
  familyStatus: vi.fn(),
  createFamilyService: vi.fn(),
  updateFamilyService: vi.fn(),
  deleteFamilyService: vi.fn(),
  checkFamilyService: vi.fn(),
  checkAllFamilyServices: vi.fn(),
  familyChecks: vi.fn(),
  saveStatusPage: vi.fn(),
  statusPageLink: vi.fn(),
  clearStatusPage: vi.fn(),
  setFamilyProbe: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn().mockResolvedValue({ ok: true }) }));

const now = new Date().toISOString();
const statusPage = {
  enabled: true,
  slug: 'status',
  hasToken: true,
  maskedToken: 'ab****yz',
  publicPath: '/status/status',
};

function service(partial: Record<string, unknown>) {
  return {
    id: 1,
    name: 'NAS',
    group: '家庭网络',
    host: '192.168.1.10',
    enabled: true,
    allowPrivate: true,
    intervalSeconds: 300,
    lastStatus: 'online',
    lastElapsedMs: 42,
    lastErrorCode: '',
    lastCheckedAt: now,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

const services = [
  service({ id: 1, name: 'NAS', url: 'https://192.168.1.10:5000/admin' }),
  service({
    id: 2,
    name: '路由器',
    host: '192.168.1.1',
    lastStatus: 'auth',
    lastErrorCode: 'timeout',
  }),
  service({ id: 3, name: '旧服务', group: '', enabled: false, lastStatus: 'unknown' }),
];

function statusPayload(page = statusPage) {
  return {
    probeEnabled: true,
    statusPage: page,
    overall: 'online',
    updatedAt: now,
    counts: { online: 1, auth: 1, error: 0, offline: 0, unknown: 1, disabled: 1 },
    total: 4,
  };
}

function listPayload(page = statusPage, items = services) {
  return { items, probeEnabled: true, statusPage: page };
}

function resetMocks() {
  vi.clearAllMocks();
  apiMocks.familyServices.mockResolvedValue(listPayload());
  apiMocks.familyStatus.mockResolvedValue(statusPayload());
  apiMocks.createFamilyService.mockResolvedValue({ service: services[0] });
  apiMocks.updateFamilyService.mockResolvedValue({ service: services[0] });
  apiMocks.deleteFamilyService.mockResolvedValue({ ok: true });
  apiMocks.checkFamilyService.mockResolvedValue({ result: {}, service: services[0] });
  apiMocks.checkAllFamilyServices.mockResolvedValue({ checked: 2, at: now });
  apiMocks.familyChecks.mockResolvedValue({ items: [] });
  apiMocks.saveStatusPage.mockResolvedValue({ statusPage });
  apiMocks.clearStatusPage.mockResolvedValue({ ok: true, cleared: true, statusPage });
}

describe('家庭服务 · 列表与检查', () => {
  beforeEach(resetMocks);

  it('按分组展示服务，主机只显示掩码且不回显完整 URL', async () => {
    renderWithProviders(<FamilyServicesSection />);
    expect(await screen.findByText('NAS')).toBeInTheDocument();
    expect(screen.getAllByText('192.168.1.10/****').length).toBeGreaterThan(0);
    expect(screen.getByText('192.168.1.1/****')).toBeInTheDocument();
    expect(screen.queryByText(/https:\/\/192\.168\.1\.10/)).not.toBeInTheDocument();
    expect(screen.getAllByText('家庭网络').length).toBeGreaterThan(0);
    expect(screen.getAllByText('未分组').length).toBeGreaterThan(0);
    expect(screen.getAllByText('在线').length).toBeGreaterThan(0);
    expect(screen.getAllByText('需登录').length).toBeGreaterThan(0);
    expect(screen.getAllByText('已停用').length).toBeGreaterThan(0);
    expect(screen.getByText(/在线 1 · 需登录 1/)).toBeInTheDocument();
  });

  it('全部检查成功后进入 60 秒冷却并禁用按钮', async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    const button = await screen.findByRole('button', { name: /全部检查/ });
    await user.click(button);
    await waitFor(() => expect(apiMocks.checkAllFamilyServices).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveTextContent(/全部检查（/);
    await user.click(button);
    expect(apiMocks.checkAllFamilyServices).toHaveBeenCalledTimes(1);
  });

  it('单条检查调用对应服务接口', async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    await user.click(await screen.findByRole('button', { name: '检查 NAS' }));
    await waitFor(() => expect(apiMocks.checkFamilyService).toHaveBeenCalledWith(1));
  });
});

describe('家庭服务 · 表单与删除', () => {
  beforeEach(resetMocks);

  it('新建服务提交完整字段', async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    await user.click(await screen.findByTestId('action-create-family-service'));
    expect(await screen.findByTestId('dialog-family-service')).toBeInTheDocument();
    expect(screen.getByLabelText(/允许内网/)).toHaveAttribute('id', 'family-allow-private');
    expect(screen.getByLabelText('启用定时探测')).toHaveAttribute('id', 'family-enabled');
    expect(screen.getByLabelText('全局探测')).toHaveAttribute('id', 'family-global-probe');
    expect(screen.getByLabelText(/启用公开状态页/)).toHaveAttribute('id', 'status-page-enabled');
    await user.type(screen.getByLabelText(/^名称/), '新服务');
    await user.type(screen.getByLabelText(/^分组/), '测试');
    await user.type(screen.getByLabelText(/^服务 URL/), 'https://example.com/health');
    await user.click(screen.getByRole('button', { name: '创建服务' }));
    await waitFor(() =>
      expect(apiMocks.createFamilyService).toHaveBeenCalledWith({
        name: '新服务',
        group: '测试',
        url: 'https://example.com/health',
        intervalSeconds: 300,
        allowPrivate: false,
        enabled: true,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-family-service')).not.toBeInTheDocument(),
    );
  });

  it('编辑时 URL 留空不随请求提交', async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    await user.click(await screen.findByRole('button', { name: '编辑 NAS' }));
    const name = screen.getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, 'NAS 2');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(apiMocks.updateFamilyService).toHaveBeenCalledTimes(1));
    const payload = apiMocks.updateFamilyService.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(payload).toMatchObject({ name: 'NAS 2', intervalSeconds: 300 });
    expect(payload).not.toHaveProperty('url');
  });

  it('删除服务需要勾选确认并调用删除接口', async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    await user.click(await screen.findByRole('button', { name: '删除 旧服务' }));
    expect(await screen.findByText('删除「旧服务」？')).toBeInTheDocument();
    await user.click(screen.getByLabelText('我了解检查历史会一并删除且不可恢复'));
    await user.click(screen.getByRole('button', { name: '删除服务' }));
    await waitFor(() => expect(apiMocks.deleteFamilyService).toHaveBeenCalledWith(3));
  });
});

describe('家庭服务 · 空态与错误', () => {
  beforeEach(resetMocks);

  it('空列表展示空态和新建入口', async () => {
    apiMocks.familyServices.mockResolvedValue(listPayload(statusPage, []));
    renderWithProviders(<FamilyServicesSection />);
    expect(await screen.findByTestId('state-empty')).toBeInTheDocument();
    expect(screen.getByText('还没有家庭服务')).toBeInTheDocument();
  });

  it('列表请求失败展示错误态并可重试', async () => {
    apiMocks.familyServices.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<FamilyServicesSection />);
    expect(await screen.findByTestId('state-error')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('NAS')).toBeInTheDocument();
  });
});

describe('公开状态页 · token', () => {
  beforeEach(resetMocks);

  it('轮换 token 只显示一次，关闭后清除', async () => {
    apiMocks.saveStatusPage.mockResolvedValue({ statusPage, token: 'tok-rotate-123' });
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    await user.click(await screen.findByRole('button', { name: '轮换 token' }));
    expect(await screen.findByText('轮换访问密钥？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '轮换 token' }));
    await waitFor(() =>
      expect(apiMocks.saveStatusPage).toHaveBeenCalledWith({
        enabled: true,
        slug: 'status',
        rotateToken: true,
      }),
    );
    const secret = await screen.findByLabelText('状态页访问密钥，已掩码');
    expect(secret).not.toHaveValue('tok-rotate-123');
    await user.click(screen.getByRole('button', { name: '显示状态页访问密钥' }));
    expect(screen.getByLabelText('状态页访问密钥')).toHaveValue('tok-rotate-123');
    expect(screen.getAllByText(/仅显示一次/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: '完成' }));
    expect(await screen.findByText('尚未复制，确定关闭？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '仍然关闭' }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue('tok-rotate-123')).not.toBeInTheDocument(),
    );
  });

  it('清除访问密钥会删除并停用状态页', async () => {
    const disabled = { ...statusPage, enabled: false, hasToken: false, maskedToken: '' };
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    await user.click(await screen.findByTestId('action-clear-status-token'));
    expect(await screen.findByText('清除访问密钥？')).toBeInTheDocument();
    apiMocks.familyStatus.mockResolvedValue(statusPayload(disabled));
    apiMocks.familyServices.mockResolvedValue(listPayload(disabled));
    await user.click(screen.getByRole('button', { name: '清除并停用' }));
    await waitFor(() => expect(apiMocks.clearStatusPage).toHaveBeenCalledTimes(1));
    expect((await screen.findAllByText('尚未生成')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('未启用').length).toBeGreaterThan(0);
  });
});

describe('公开状态页 · 路径与禁用', () => {
  beforeEach(resetMocks);

  it('非法 slug 在前端拦截，不提交保存', async () => {
    const user = userEvent.setup();
    renderWithProviders(<FamilyServicesSection />);
    const slug = await screen.findByLabelText(/状态页路径/);
    await user.clear(slug);
    await user.type(slug, 'Bad Status');
    await user.click(screen.getByTestId('action-save-status-page'));
    expect(await screen.findByText(/只能包含小写字母、数字和短横线/)).toBeInTheDocument();
    expect(apiMocks.saveStatusPage).not.toHaveBeenCalled();
  });

  it('未启用时复制链接与预览禁用并说明原因', async () => {
    const disabled = { ...statusPage, enabled: false };
    apiMocks.familyStatus.mockResolvedValue(statusPayload(disabled));
    apiMocks.familyServices.mockResolvedValue(listPayload(disabled));
    renderWithProviders(<FamilyServicesSection />);
    expect(await screen.findByTestId('action-copy-status-link')).toBeDisabled();
    expect(screen.getByTestId('action-preview-status-page')).toBeDisabled();
    expect(screen.getByTestId('state-disabled')).toHaveTextContent(/启用并生成访问密钥/);
  });
});
