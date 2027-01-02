import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import {
  makeAccessLog,
  makeAccessPage,
  makeAiAccessLog,
  makeSettingsResponse,
  makeTraffic,
} from './logs-fixtures';
import { ApiError } from '@/lib/errors';
import { AccessLogsTab } from './access-logs-tab';

const apiMocks = vi.hoisted(() => ({
  accessLogs: vi.fn(),
  accessLogAttribution: vi.fn(),
  trafficStats: vi.fn(),
  settings: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
      <button type="button" onClick={() => navigate(-1)}>
        后退
      </button>
      <button type="button" onClick={() => navigate(1)}>
        前进
      </button>
    </div>
  );
}

function renderAccess(route = '/logs?tab=access') {
  return renderWithProviders(
    <>
      <LocationProbe />
      <AccessLogsTab />
    </>,
    { route },
  );
}

const COMBO = encodeURIComponent(JSON.stringify(['id:1', 'gpt-4o-mini']));

const ACCESS_KEYS = [
  { id: 1, name: '主密钥', aggregateId: 1, aggregateName: '主聚合' },
  { id: 2, name: '备用密钥', aggregateId: 1, aggregateName: '主聚合' },
];

function withAccessKeys(
  page: Record<string, unknown>,
  accessKeys: Record<string, unknown>[] = ACCESS_KEYS,
): Record<string, unknown> {
  return { ...page, meta: { accessKeys } };
}

function lastAccessCall(): Record<string, unknown> | undefined {
  return apiMocks.accessLogs.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockResolvedValue(makeTraffic());
  apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [makeAccessLog()] }));
  apiMocks.accessLogAttribution.mockRejectedValue(
    new ApiError({ message: '该日志没有失败链路归因数据', status: 422 }),
  );
  apiMocks.settings.mockResolvedValue(makeSettingsResponse('90'));
});

describe('访问日志 URL 筛选', () => {
  it('从 URL 恢复全部筛选并映射组合参数', async () => {
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({ total: 120, page: 2, totalPages: 3, items: [makeAiAccessLog()] }),
    );
    renderAccess(
      `/logs?tab=access&range=30d&kind=ai&status=error&accessQ=req&stream=1&page=2&combo=${COMBO}`,
    );

    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({
          range: '30d',
          kind: 'ai',
          status: 'error',
          q: 'req',
          page: 2,
          pageSize: 50,
          stream: true,
          resourceId: 1,
          model: 'gpt-4o-mini',
        }),
      ),
    );
    expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '30d' });
    expect(screen.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('searchbox', { name: '搜索访问日志' })).toHaveValue('req');
    expect(screen.getByRole('checkbox', { name: '只看流式' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: '渠道 · 模型' })).toBeInTheDocument();
  });

  it('切换范围写入 URL 并重新请求', async () => {
    const user = userEvent.setup();
    renderAccess();
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: '24 小时' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '24h', page: 1 }),
      ),
    );
    expect(screen.getByTestId('location').textContent).toContain('range=24h');

    await user.click(screen.getByRole('button', { name: '7 天' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '7d' })),
    );
    expect(screen.getByTestId('location').textContent).not.toContain('range=');
  });
});

describe('访问日志搜索与翻页', () => {
  it('搜索防抖后写入 URL 并请求 q', async () => {
    const user = userEvent.setup();
    renderAccess();
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());

    await user.type(screen.getByRole('searchbox', { name: '搜索访问日志' }), 'main');
    await waitFor(
      () =>
        expect(apiMocks.accessLogs).toHaveBeenCalledWith(
          expect.objectContaining({ q: 'main', page: 1 }),
        ),
      { timeout: 3000 },
    );
    expect(screen.getByTestId('location').textContent).toContain('accessQ=main');
  });

  it('翻页可前进后退并恢复页码', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({ total: 120, page: 1, totalPages: 3, items: [makeAccessLog()] }),
    );
    renderAccess();
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    await screen.findByText(/共 120 条/);

    await user.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })),
    );
    expect(screen.getByTestId('location').textContent).toContain('page=2');

    await user.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 1 })),
    );
    expect(screen.getByTestId('location').textContent).not.toContain('page=2');
  });
});

describe('访问日志详情与状态', () => {
  it('详情抽屉展示 AI 字段且过滤敏感键', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [makeAiAccessLog()] }));
    renderAccess();
    const openButtons = await screen.findAllByRole('button', { name: '查看访问日志 #102' });
    await user.click(openButtons[0]);

    const sheet = await screen.findByTestId('sheet-access-log');
    expect(within(sheet).getByText('访问日志详情')).toBeInTheDocument();
    expect(within(sheet).getByText('gpt-4o-mini → gpt-4o-mini-2024')).toBeInTheDocument();
    expect(within(sheet).getByText('主渠道 · main-channel')).toBeInTheDocument();
    expect(within(sheet).getByText('主密钥 (#12)')).toBeInTheDocument();
    expect(within(sheet).getByText('备 1（第 2 个） · 上游请求 2 次')).toBeInTheDocument();
    expect(within(sheet).getByText('流式')).toBeInTheDocument();
    expect(within(sheet).getByText('req-1')).toBeInTheDocument();
    expect(within(sheet).getByText('示例明细')).toBeInTheDocument();
    expect(sheet).not.toHaveTextContent('sk-should-never-render');
  });

  it('空状态与错误重试', async () => {
    apiMocks.accessLogs.mockResolvedValueOnce(makeAccessPage({ items: [], total: 0 }));
    const first = renderAccess();
    expect((await screen.findAllByText('当前筛选条件下没有访问记录。')).length).toBeGreaterThan(0);
    first.unmount();

    const user = userEvent.setup();
    apiMocks.accessLogs.mockRejectedValueOnce(new Error('访问接口不可用'));
    renderAccess();
    expect((await screen.findAllByText('访问接口不可用')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /重试/ })[0]);
    expect((await screen.findAllByText('主订阅')).length).toBeGreaterThan(0);
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalledTimes(3));
  });
});

describe('访问日志保留期范围选项', () => {
  it('保留期 365 时显示 180/365 天选项并可请求；traffic 映射 30d', async () => {
    apiMocks.settings.mockResolvedValue(makeSettingsResponse('365'));
    const user = userEvent.setup();
    renderAccess('/logs?tab=access&kind=ai');
    await waitFor(() => expect(apiMocks.settings).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: '180 天' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '365 天' })).toBeInTheDocument();
    expect(screen.getByText(/访问日志保留 365 天/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '365 天' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '365d' })),
    );
    expect(screen.getByTestId('location').textContent).toContain('range=365d');
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenLastCalledWith({ range: '30d' }));
  });
});

describe('访问日志保留期收敛与错误', () => {
  it('保留期 90 时隐藏 180/365；URL 365d 先等待设置再收敛到 90d', async () => {
    let resolveSettings: (value: unknown) => void = () => {};
    apiMocks.settings.mockImplementationOnce(
      () => new Promise((resolve) => (resolveSettings = resolve)),
    );
    renderAccess('/logs?tab=access&range=365d');
    expect(screen.queryByTestId('location')?.textContent).toContain('range=365d');
    expect(apiMocks.accessLogs).not.toHaveBeenCalled();
    resolveSettings(makeSettingsResponse('90'));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '90d' })),
    );
    expect(apiMocks.accessLogs).not.toHaveBeenCalledWith(
      expect.objectContaining({ range: '365d' }),
    );
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('range=90d'));
    expect(screen.queryByRole('button', { name: '180 天' })).toBeNull();
    expect(screen.queryByRole('button', { name: '365 天' })).toBeNull();
  });

  it('设置读取失败按 90 天选项运行且不阻塞查询', async () => {
    apiMocks.settings.mockRejectedValueOnce(new Error('settings down'));
    renderAccess();
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '7d' })),
    );
    expect(screen.queryByRole('button', { name: '180 天' })).toBeNull();
    expect(screen.getByText(/访问日志保留 90 天/)).toBeInTheDocument();
  });

  it('invalid_range 展示可执行错误文案与重试', async () => {
    apiMocks.settings.mockResolvedValue(makeSettingsResponse('365'));
    const message = '查询范围超过当前保留期（90 天）；改选较小范围，或到「日志设置」调整保留期。';
    apiMocks.accessLogs
      .mockRejectedValueOnce(new ApiError({ message, status: 422, code: 'invalid_range' }))
      .mockResolvedValueOnce(makeAccessPage({ items: [makeAccessLog()] }));
    const user = userEvent.setup();
    renderAccess('/logs?tab=access&range=365d');
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /重试/ })[0]);
    expect((await screen.findAllByText('主订阅')).length).toBeGreaterThan(0);
  });

  it('非法 range 参数回落 7d 并从 URL 清除', async () => {
    renderAccess('/logs?tab=access&range=bad');
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '7d' })),
    );
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('range='));
  });
});

describe('F12 访问日志范围规范化', () => {
  it('非法 range：replace 清理并保留其他筛选与样本参数，提示默认范围', async () => {
    renderAccess('/logs?tab=access&range=bad&page=3&accessQ=req&kind=ai&sampleRange=6h');

    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '7d', q: 'req', page: 1, kind: 'ai' }),
      ),
    );
    expect(apiMocks.accessLogs).not.toHaveBeenCalledWith(expect.objectContaining({ range: 'bad' }));
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('accessQ=req');
      expect(search).toContain('kind=ai');
      expect(search).toContain('sampleRange=6h');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：7 天');
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });
});

describe('F12 访问日志 range=all 与保留期收敛', () => {
  it('range=all 不支持，回退 7d 并移除 range', async () => {
    renderAccess('/logs?tab=access&range=all');

    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ range: '7d' })),
    );
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('range='));
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：7 天');
  });

  it('保留期收敛：重置 page、保留筛选且不弹出范围提示', async () => {
    apiMocks.settings.mockResolvedValue(makeSettingsResponse('90'));
    renderAccess('/logs?tab=access&range=365d&page=3&accessQ=req');

    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '90d', q: 'req', page: 1 }),
      ),
    );
    expect(apiMocks.accessLogs).not.toHaveBeenCalledWith(
      expect.objectContaining({ range: '365d' }),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).toContain('range=90d');
      expect(search).toContain('accessQ=req');
      expect(search).not.toContain('page=');
    });
    expect(toastMocks.info).not.toHaveBeenCalled();
  });
});

function detailPairs(sheet: HTMLElement): [string, string][] {
  const dts = Array.from(sheet.querySelectorAll('dt'));
  const dds = Array.from(sheet.querySelectorAll('dd'));
  return dts.map((dt, index) => [dt.textContent || '', dds[index]?.textContent || '']);
}

function detailMap(sheet: HTMLElement): Record<string, string> {
  return Object.fromEntries(detailPairs(sheet));
}

function detailLabels(sheet: HTMLElement): string[] {
  return Array.from(sheet.querySelectorAll('dt')).map((dt) => dt.textContent || '');
}

async function openDetail(log: Record<string, unknown>): Promise<HTMLElement> {
  apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [log] }));
  const user = userEvent.setup();
  renderAccess();
  const buttons = await screen.findAllByRole('button', {
    name: `查看访问日志 #${String(log.id)}`,
  });
  await user.click(buttons[0]);
  return screen.findByTestId('sheet-access-log');
}

function newLogFixture(overrides: Record<string, unknown> = {}) {
  return makeAiAccessLog({
    id: 102,
    targetName: '主聚合',
    slug: 'demo-ai',
    channelName: '改名后的渠道',
    ...overrides,
  });
}

function oldLogFixture() {
  return makeAiAccessLog({
    id: 103,
    targetName: '主聚合',
    slug: 'demo-ai',
    channelName: '改名后的渠道',
    detail: {
      request_type: 'chat',
      protocol: 'openai',
      request_id: 'req-fixture-2',
      mode: 'regular',
      priority: 10,
      weight: 20,
      client_model: 'gpt-4o-mini',
      target_type: 'chat',
      upstream_resource: '主渠道',
      resource_slug: 'main-channel',
    },
  });
}

function abort499NewFixture() {
  return makeAiAccessLog({
    id: 104,
    status: 499,
    targetName: '主聚合',
    slug: 'demo-ai',
    firstByteMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    channelName: '改名后的渠道',
    detail: {
      request_type: 'chat',
      protocol: 'anthropic',
      request_id: 'req-fixture-3',
      mode: 'primary_backup',
      client_model: 'gpt-4o-mini',
      upstream_resource: '备渠道',
      resource_slug: 'backup-channel',
      abort_stage: 'streaming',
      abort_upstream_status: 200,
      abort_candidate_index: 2,
      abort_upstream_attempts: 3,
      upstream_key_id: 7,
      upstream_key_name: '备密钥',
    },
  });
}

function abort499OldFixture() {
  return makeAiAccessLog({
    id: 105,
    status: 499,
    targetName: '主聚合',
    slug: 'demo-ai',
    firstByteMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    channelName: '改名后的渠道',
    detail: {
      request_type: 'chat',
      protocol: 'anthropic',
      request_id: 'req-fixture-4',
      mode: 'primary_backup',
      client_model: 'gpt-4o-mini',
      upstream_resource: '备渠道',
      resource_slug: 'backup-channel',
      abort_stage: 'awaiting_upstream_headers',
      abort_upstream_status: 0,
      abort_candidate_index: 2,
      abort_upstream_attempts: 3,
    },
  });
}

function probeFixture(overrides: Record<string, unknown> = {}) {
  return makeAccessLog({
    id: 106,
    kind: 'ai',
    targetType: 'aggregate',
    targetName: '主聚合',
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'HEAD',
    path: '/ai/demo-ai/api/hello',
    status: 200,
    bytes: 0,
    durationMs: 1,
    firstByteMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    isStream: false,
    model: '',
    upstreamModel: '',
    channelName: '',
    detail: { request_id: 'req-fixture-5' },
    ...overrides,
  });
}

it('新日志：7 行按序，原始键不重复', async () => {
  const sheet = await openDetail(newLogFixture());
  const rows = detailMap(sheet);
  const labels = detailLabels(sheet);
  const order = ['AI 聚合', '聚合模式', '请求模型', 'AI 模型', '实际模型', '命中候选', '上游密钥'];
  const positions = order.map((label) => labels.indexOf(label));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(labels.indexOf('首字时间')).toBeLessThan(positions[1]);
  expect(positions[positions.length - 1]).toBeLessThan(labels.indexOf('Tokens'));
  expect(rows['AI 聚合']).toBe('主聚合 · demo-ai');
  expect(rows['聚合模式']).toBe('主备');
  expect(rows['请求模型']).toBe('gpt-4o-mini');
  expect(rows['AI 模型']).toBe('主渠道 · main-channel');
  expect(rows['实际模型']).toBe('gpt-4o-mini → gpt-4o-mini-2024');
  expect(rows['命中候选']).toBe('备 1（第 2 个） · 上游请求 2 次');
  expect(rows['上游密钥']).toBe('主密钥 (#12)');
  expect(rows['首字时间']).toBe('240 ms');
  expect(rows['Tokens']).toBe('↓120 输入 · ↑80 输出');
  expect(rows['传输方式']).toBe('流式');
  expect(rows['请求类型']).toBe('对话');
  expect(rows['协议']).toBe('OpenAI');
  expect(rows['请求 ID']).toBe('req-1');
  for (const key of [
    'client_model',
    'mode',
    'priority',
    'weight',
    'target_type',
    'upstream_key_id',
    'upstream_key_name',
    'candidate_index',
    'upstream_attempts',
  ]) {
    expect(labels).not.toContain(key);
  }
  expect(rows['中断阶段']).toBeUndefined();
  expect(rows['上游状态']).toBeUndefined();
});

it('旧日志：不显示命中候选与上游密钥，原始键不重复', async () => {
  const sheet = await openDetail(oldLogFixture());
  const rows = detailMap(sheet);
  const labels = detailLabels(sheet);
  expect(rows['聚合模式']).toBe('常规');
  expect(rows['请求模型']).toBe('gpt-4o-mini');
  expect(rows['AI 模型']).toBe('主渠道 · main-channel');
  expect(rows['实际模型']).toBe('gpt-4o-mini → gpt-4o-mini-2024');
  expect(rows['命中候选']).toBeUndefined();
  expect(rows['上游密钥']).toBeUndefined();
  expect(rows['中断阶段']).toBeUndefined();
  expect(rows['上游状态']).toBeUndefined();
  for (const key of ['client_model', 'mode', 'priority', 'weight', 'target_type']) {
    expect(labels).not.toContain(key);
  }
});

it('流式错误：stream_error=true 显示中文行，不显示原始键', async () => {
  const sheet = await openDetail(
    newLogFixture({
      id: 150,
      detail: {
        request_type: 'chat',
        request_id: 'req-stream-1',
        stream_error: true,
        error: { type: 'upstream_error', status_code: 502 },
      },
    }),
  );
  const rows = detailMap(sheet);
  expect(rows['流式错误']).toBe('是');
  expect(rows['错误']).toBe('upstream_error（返回 502）');
  expect(detailLabels(sheet)).not.toContain('stream_error');
});

it.each([
  ['false', { request_id: 'req-stream-2', stream_error: false }],
  ['缺失', { request_id: 'req-stream-3' }],
])('stream_error=%s 不显示流式错误行，也不出现原始键', async (_label, detail) => {
  const sheet = await openDetail(newLogFixture({ id: 151, detail }));
  expect(detailMap(sheet)['流式错误']).toBeUndefined();
  expect(detailLabels(sheet)).not.toContain('stream_error');
});

it('499 新行：回退 abort_*，显示上游密钥与中文中断行', async () => {
  const sheet = await openDetail(abort499NewFixture());
  const rows = detailMap(sheet);
  const labels = detailLabels(sheet);
  expect(rows['状态']).toBe('499（失败）');
  expect(rows['命中候选']).toBe('备 1（第 2 个） · 上游请求 3 次');
  expect(rows['上游密钥']).toBe('备密钥 (#7)');
  expect(rows['AI 模型']).toBe('备渠道 · backup-channel');
  expect(rows['中断阶段']).toBe('流式传输中');
  expect(rows['上游状态']).toBe('200');
  expect(rows['首字时间']).toBeUndefined();
  expect(rows['Tokens']).toBeUndefined();
  for (const key of [
    'abort_candidate_index',
    'abort_upstream_attempts',
    'abort_stage',
    'abort_upstream_status',
  ]) {
    expect(labels).not.toContain(key);
  }
});

it('499 旧行：无上游密钥，中文中断行仍显示', async () => {
  const sheet = await openDetail(abort499OldFixture());
  const rows = detailMap(sheet);
  const labels = detailLabels(sheet);
  expect(rows['命中候选']).toBe('备 1（第 2 个） · 上游请求 3 次');
  expect(rows['中断阶段']).toBe('等待上游响应头');
  expect(rows['上游状态']).toBe('无记录');
  expect(rows['上游密钥']).toBeUndefined();
  for (const key of [
    'abort_candidate_index',
    'abort_upstream_attempts',
    'abort_stage',
    'abort_upstream_status',
  ]) {
    expect(labels).not.toContain(key);
  }
});

it('探测行：请求类型显示连接预热探测，不显示调用链', async () => {
  const sheet = await openDetail(probeFixture());
  const rows = detailMap(sheet);
  const labels = detailLabels(sheet);
  expect(rows['请求类型']).toBe('连接预热探测');
  expect(rows['请求']).toBe('HEAD /ai/demo-ai/api/hello');
  expect(rows['状态']).toBe('200');
  for (const label of [
    '聚合模式',
    '请求模型',
    'AI 模型',
    '实际模型',
    '命中候选',
    '上游密钥',
    '首字时间',
    'Tokens',
  ]) {
    expect(labels).not.toContain(label);
  }
  expect(labels).not.toContain('request_type');
});

it('命中候选格式矩阵：主备/常规/未知 mode/次数缺失', async () => {
  const cases = [
    {
      detail: { mode: 'primary_backup', candidate_index: 1, upstream_attempts: 1 },
      expected: '主 · 上游请求 1 次',
    },
    {
      detail: { mode: 'primary_backup', candidate_index: 3, upstream_attempts: 3 },
      expected: '备 2（第 3 个） · 上游请求 3 次',
    },
    {
      detail: {
        mode: 'regular',
        candidate_index: 3,
        priority: 10,
        weight: 20,
        upstream_attempts: 1,
      },
      expected: '候选 3 · 优先级 10 · 权重 20 · 上游请求 1 次',
    },
    {
      detail: { mode: 'regular', candidate_index: 2, priority: 10, upstream_attempts: 1 },
      expected: '候选 2 · 优先级 10 · 上游请求 1 次',
    },
    {
      detail: { mode: 'unknown-mode', candidate_index: 2, upstream_attempts: 1 },
      expected: '候选 2 · 上游请求 1 次',
    },
    {
      detail: { mode: 'primary_backup', candidate_index: 2 },
      expected: '备 1（第 2 个）',
    },
  ];
  for (const item of cases) {
    const sheet = await openDetail(
      newLogFixture({ detail: { ...item.detail, request_id: 'req-fmt' } }),
    );
    expect(detailMap(sheet)['命中候选']).toBe(item.expected);
    cleanup();
  }
});

it('上游密钥/资源名/未知 mode/探测 401 的显示', async () => {
  const none = await openDetail(
    newLogFixture({ detail: { request_id: 'req-none', upstream_key_id: 0 } }),
  );
  expect(detailMap(none)['上游密钥']).toBe('不需要鉴权');
  cleanup();
  const idOnly = await openDetail(
    newLogFixture({ detail: { request_id: 'req-id', upstream_key_id: 12 } }),
  );
  expect(detailMap(idOnly)['上游密钥']).toBe('#12');
  cleanup();
  const invalid = await openDetail(
    newLogFixture({ detail: { request_id: 'req-invalid', upstream_key_id: -1 } }),
  );
  expect(detailMap(invalid)['上游密钥']).toBeUndefined();
  cleanup();
  const noName = await openDetail(
    newLogFixture({ detail: { request_id: 'req-no-name', resource_slug: 'slug-only' } }),
  );
  expect(detailMap(noName)['AI 模型']).toBeUndefined();
  cleanup();
  const unknownMode = await openDetail(
    newLogFixture({ detail: { request_id: 'req-unknown-mode', mode: 'custom-mode' } }),
  );
  expect(detailMap(unknownMode)['聚合模式']).toBe('custom-mode');
  cleanup();
  const probe401 = await openDetail(probeFixture({ status: 401 }));
  expect(detailMap(probe401)['请求类型']).toBe('连接预热探测');
  expect(detailMap(probe401)['状态']).toBe('401（失败）');
});

it('敏感键兜底：mask/key_prefix/upstream_key* 不以原键回显', async () => {
  const sheet = await openDetail(
    newLogFixture({
      detail: {
        request_id: 'req-sensitive',
        upstream_key_id: 12,
        upstream_key_name: '主密钥',
        mask: 'sk-masked-should-not-render',
        key_prefix: 'sk-prefix-should-not-render',
        upstream_key: 'sk-raw-should-not-render',
        upstream_key_mask: 'sk-masked-2-should-not-render',
      },
    }),
  );
  for (const key of ['mask', 'key_prefix', 'upstream_key', 'upstream_key_mask']) {
    expect(detailLabels(sheet)).not.toContain(key);
  }
  expect(sheet).not.toHaveTextContent('should-not-render');
  // HANDLED_KEYS 里的 upstream_key_id / upstream_key_name 正常显示，不受兜底影响。
  expect(detailMap(sheet)['上游密钥']).toBe('主密钥 (#12)');
});

it('上游密钥空值边界：null/空串/缺失/字符串 0 不显示，数字 0 才显示不需要鉴权', async () => {
  const cases: [string, Record<string, unknown>][] = [
    ['null', { request_id: 'req-null', upstream_key_id: null }],
    ['空串', { request_id: 'req-empty', upstream_key_id: '' }],
    ['缺失', { request_id: 'req-missing' }],
    ['字符串 0', { request_id: 'req-string-zero', upstream_key_id: '0' }],
  ];
  for (const [label, detail] of cases) {
    const sheet = await openDetail(newLogFixture({ detail }));
    expect(detailMap(sheet)['上游密钥'], label).toBeUndefined();
    cleanup();
  }
  const zero = await openDetail(
    newLogFixture({ detail: { request_id: 'req-zero', upstream_key_id: 0 } }),
  );
  expect(detailMap(zero)['上游密钥']).toBe('不需要鉴权');
});

const COST_ROW_CASES: [string, Record<string, unknown>, string][] = [
  ['按量金额', { cost: 0.0123, cost_mode: 'usage' }, '0.0123 元'],
  [
    '表达式档位',
    { cost: 0.0123, cost_mode: 'expression', cost_tier: '非高峰' },
    '0.0123 元 · 非高峰',
  ],
  ['null', { cost: null, cost_mode: 'usage' }, '费用未知'],
  ['字符串', { cost: '0.01', cost_mode: 'usage' }, '费用未知'],
  ['负数', { cost: -1, cost_mode: 'usage' }, '费用未知'],
  ['超过上限', { cost: 1_000_000_000_001, cost_mode: 'usage' }, '费用未知'],
  ['未知 true', { cost_unknown: true }, '费用未知'],
  ['未知 1', { cost_unknown: 1 }, '费用未知'],
  ['零', { cost: 0, cost_mode: 'usage' }, '0 元'],
  ['恰好上限', { cost: 1_000_000_000_000, cost_mode: 'usage' }, '1000000000000 元'],
  ['1.5', { cost: 1.5, cost_mode: 'usage' }, '1.5 元'],
  ['12', { cost: 12, cost_mode: 'usage' }, '12 元'],
  ['0.000001', { cost: 0.000001, cost_mode: 'usage' }, '0.000001 元'],
  ['1234.567891', { cost: 1234.567891, cost_mode: 'usage' }, '1234.567891 元'],
];

describe('AC7-1 详情面板费用行', () => {
  it.each(COST_ROW_CASES)('四步情形与金额格式矩阵：%s', async (label, detail, expected) => {
    const sheet = await openDetail(
      newLogFixture({ detail: { request_id: `req-${label}`, ...detail } }),
    );
    expect(detailMap(sheet)['费用'], label).toBe(expected);
    cleanup();
  });

  it('未计费与无键行没有费用行；五个键不进「其他」区', async () => {
    for (const detail of [{ cost_unbilled: true }, {}]) {
      const sheet = await openDetail(
        newLogFixture({ detail: { request_id: 'req-none', ...detail } }),
      );
      expect(detailMap(sheet)['费用']).toBeUndefined();
      for (const key of ['cost', 'cost_mode', 'cost_tier', 'cost_unknown', 'cost_unbilled']) {
        expect(detailLabels(sheet)).not.toContain(key);
      }
      cleanup();
    }
  });

  it('行序：缓存 Tokens → 费用 → 传输方式', async () => {
    const sheet = await openDetail(
      newLogFixture({
        detail: {
          request_id: 'req-order',
          cache: { read_tokens: 100, creation_tokens: 50 },
          cost: 0.0123,
          cost_mode: 'usage',
        },
      }),
    );
    const labels = detailLabels(sheet);
    expect(labels.indexOf('缓存 Tokens')).toBeLessThan(labels.indexOf('费用'));
    expect(labels.indexOf('费用')).toBeLessThan(labels.indexOf('传输方式'));
  });

  it('探测行没有费用行', async () => {
    const sheet = await openDetail(
      probeFixture({ detail: { request_id: 'req-probe-cost', cost: 0.0123, cost_mode: 'usage' } }),
    );
    expect(detailMap(sheet)['费用']).toBeUndefined();
    expect(detailLabels(sheet)).not.toContain('cost');
  });
});

describe('访问日志访问密钥筛选', () => {
  it('选项来自 meta.accessKeys，打开下拉不额外请求', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(
      withAccessKeys(makeAccessPage({ items: [makeAccessLog()] })),
    );
    renderAccess('/logs?tab=access');
    const select = await screen.findByRole('combobox', { name: '访问密钥' });
    expect(select).toHaveTextContent('全部密钥');
    const callsBeforeOpen = apiMocks.accessLogs.mock.calls.length;
    await user.click(select);
    expect(await screen.findByRole('option', { name: '主密钥 · 主聚合' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '备用密钥 · 主聚合' })).toBeInTheDocument();
    expect(apiMocks.accessLogs.mock.calls.length).toBe(callsBeforeOpen);
  });

  it('选择密钥后写入 accessKey、回到第 1 页且计入 activeCount', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(
      withAccessKeys(
        makeAccessPage({ total: 120, page: 3, totalPages: 3, items: [makeAccessLog()] }),
      ),
    );
    renderAccess('/logs?tab=access&page=3');
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 3 })),
    );
    await user.click(await screen.findByRole('combobox', { name: '访问密钥' }));
    await user.click(await screen.findByRole('option', { name: '主密钥 · 主聚合' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ accessKeyId: 1, page: 1 }),
      ),
    );
    const location = screen.getByTestId('location').textContent || '';
    expect(location).toContain('accessKey=1');
    expect(location).not.toContain('page=3');
    expect(screen.getByRole('button', { name: '清除筛选（1）' })).toBeInTheDocument();
  });
});

describe('访问日志访问密钥筛选 URL', () => {
  it('从 URL 恢复已选密钥，清除筛选一并清掉 accessKey', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(withAccessKeys(makeAccessPage()));
    renderAccess('/logs?tab=access&accessKey=2');
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ accessKeyId: 2, page: 1 }),
      ),
    );
    const select = await screen.findByRole('combobox', { name: '访问密钥' });
    expect(select).toHaveTextContent('备用密钥 · 主聚合');

    await user.click(screen.getByRole('button', { name: '清除筛选（1）' }));
    await waitFor(() => expect(lastAccessCall()?.accessKeyId).toBeUndefined());
    expect(screen.getByTestId('location').textContent).not.toContain('accessKey=');
    expect(screen.getByRole('combobox', { name: '访问密钥' })).toHaveTextContent('全部密钥');
  });

  it('已选密钥不在选项中时追加「密钥 #id」并保持可清除', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(withAccessKeys(makeAccessPage()));
    renderAccess('/logs?tab=access&accessKey=9');
    const select = await screen.findByRole('combobox', { name: '访问密钥' });
    expect(select).toHaveTextContent('密钥 #9');

    await user.click(select);
    expect(await screen.findByRole('option', { name: '密钥 #9' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: '全部密钥' }));
    await waitFor(() => expect(lastAccessCall()?.accessKeyId).toBeUndefined());
    expect(screen.getByTestId('location').textContent).not.toContain('accessKey=');
  });
});

describe('访问日志访问密钥筛选降级', () => {
  it('没有 meta.accessKeys 或选项为空且未筛选时隐藏下拉', async () => {
    renderAccess();
    await screen.findAllByText('主订阅');
    expect(screen.queryByRole('combobox', { name: '访问密钥' })).not.toBeInTheDocument();
    cleanup();

    apiMocks.accessLogs.mockResolvedValue(withAccessKeys(makeAccessPage(), []));
    renderAccess();
    await screen.findAllByText('主订阅');
    expect(screen.queryByRole('combobox', { name: '访问密钥' })).not.toBeInTheDocument();
  });
});

describe('访问日志访问密钥列与详情', () => {
  it('桌面列位置在目标之后', async () => {
    apiMocks.accessLogs.mockResolvedValue(
      withAccessKeys(makeAccessPage({ items: [makeAccessLog({ accessKeyName: '主密钥' })] })),
    );
    renderAccess();
    const table = await screen.findByTestId('access-logs-table');
    await screen.findByText('主密钥');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((header) => header.textContent || '');
    const index = headers.indexOf('访问密钥');
    expect(index).toBeGreaterThan(-1);
    expect(index).toBe(headers.indexOf('目标') + 1);
  });

  it('桌面列显示名称 title，旧行显示「—」', async () => {
    apiMocks.accessLogs.mockResolvedValue(
      withAccessKeys(
        makeAccessPage({
          items: [
            makeAccessLog({ id: 201, accessKeyId: 1, accessKeyName: '主密钥' }),
            makeAccessLog({ id: 202, targetName: '旧订阅' }),
          ],
        }),
      ),
    );
    renderAccess();
    const table = await screen.findByTestId('access-logs-table');
    await screen.findByText('主密钥');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((header) => header.textContent || '');
    const index = headers.indexOf('访问密钥');
    const rows = within(table).getAllByRole('row');
    const keyedRow = rows.find((row) => within(row).queryByText('主密钥'));
    const oldRow = rows.find((row) => within(row).queryByText('旧订阅'));
    const keyedCell = within(keyedRow as HTMLElement).getAllByRole('cell')[index];
    expect(within(keyedCell).getByText('主密钥')).toHaveAttribute('title', '主密钥 (#1)');
    expect(within(oldRow as HTMLElement).getAllByRole('cell')[index]).toHaveTextContent('—');
  });
});

describe('访问日志访问密钥详情', () => {
  it('详情在目标与请求之间显示「访问密钥（聚合）」，原始键不重复', async () => {
    const sheet = await openDetail(
      makeAccessLog({
        id: 201,
        accessKeyId: 1,
        accessKeyName: '主密钥',
        detail: { access_key_id: 1, access_key_name: '主密钥' },
      }),
    );
    const rows = detailMap(sheet);
    const labels = detailLabels(sheet);
    expect(rows['访问密钥（聚合）']).toBe('主密钥 (#1)');
    expect(labels.indexOf('访问密钥（聚合）')).toBeGreaterThan(labels.indexOf('目标'));
    expect(labels.indexOf('访问密钥（聚合）')).toBeLessThan(labels.indexOf('请求'));
    expect(labels).not.toContain('access_key_id');
    expect(labels).not.toContain('access_key_name');
  });

  it('详情值：只有 id 显示 #id，只有名称显示名称，旧响应仅从 detail 解析', async () => {
    const cases: [Record<string, unknown>, string | undefined][] = [
      [{ accessKeyId: 7 }, '#7'],
      [{ accessKeyName: '孤名' }, '孤名'],
      [{}, undefined],
      [{ detail: { access_key_id: 9, access_key_name: '历史密钥' } }, '历史密钥 (#9)'],
    ];
    for (const [overrides, expected] of cases) {
      const sheet = await openDetail(makeAccessLog({ id: 301, ...overrides }));
      expect(detailMap(sheet)['访问密钥（聚合）'], JSON.stringify(overrides)).toBe(expected);
      cleanup();
    }
  });

  it('旧日志详情不渲染密钥行且不回填', async () => {
    const sheet = await openDetail(makeAccessLog({ id: 401, targetName: '旧订阅' }));
    expect(detailMap(sheet)['访问密钥（聚合）']).toBeUndefined();
    expect(detailLabels(sheet)).not.toContain('access_key_id');
  });
});

describe('访问日志归因筛选 · 显示与写入', () => {
  it('仅 AI 显示错误类别与仅重试/仅主备切换，可写入 URL 并请求', async () => {
    const user = userEvent.setup();
    renderAccess('/logs?tab=access&kind=ai');
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    const category = await screen.findByRole('combobox', { name: '错误类别' });
    expect(category).toHaveTextContent('全部错误类别');
    const retried = screen.getByRole('checkbox', { name: '仅重试' });
    const failover = screen.getByRole('checkbox', { name: '仅主备切换' });
    expect(retried).not.toBeChecked();
    expect(failover).not.toBeChecked();
    expect(retried.closest('label')).toHaveClass('min-h-10', 'max-lg:min-h-11');

    await user.click(category);
    await user.click(await screen.findByRole('option', { name: '上游鉴权失败（401/403）' }));
    await waitFor(() =>
      expect(lastAccessCall()).toEqual(
        expect.objectContaining({ kind: 'ai', errorCategory: 'upstream_auth', page: 1 }),
      ),
    );
    await user.click(retried);
    await waitFor(() =>
      expect(lastAccessCall()).toEqual(expect.objectContaining({ retried: true })),
    );
    await user.click(failover);
    await waitFor(() =>
      expect(lastAccessCall()).toEqual(expect.objectContaining({ failover: true })),
    );

    const location = screen.getByTestId('location').textContent || '';
    expect(location).toContain('errorCategory=upstream_auth');
    expect(location).toContain('retried=1');
    expect(location).toContain('failover=1');
    expect(screen.getByTestId('nav-type').textContent).toBe('PUSH');
    expect(screen.getByRole('button', { name: '清除筛选（4）' })).toBeInTheDocument();
  });

  it('非 AI 类型隐藏归因筛选且不附带归因参数', async () => {
    renderAccess(
      '/logs?tab=access&kind=subscription&errorCategory=upstream_auth&retried=1&failover=1',
    );
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: '错误类别' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '仅重试' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: '仅主备切换' })).not.toBeInTheDocument();
    const call = lastAccessCall()!;
    expect(call.kind).toBe('subscription');
    expect(call.errorCategory).toBeUndefined();
    expect(call.retried).toBeUndefined();
    expect(call.failover).toBeUndefined();
  });
});

describe('访问日志归因筛选 · URL 恢复与清除', () => {
  it('从 URL 恢复归因筛选并与现有筛选 AND，清除筛选一并删除', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(withAccessKeys(makeAccessPage()));
    renderAccess(
      '/logs?tab=access&range=30d&kind=ai&status=error&errorCategory=upstream_auth&retried=1&failover=1&accessKey=2&page=3',
    );
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({
          range: '30d',
          kind: 'ai',
          status: 'error',
          errorCategory: 'upstream_auth',
          retried: true,
          failover: true,
          accessKeyId: 2,
          page: 3,
        }),
      ),
    );
    expect(await screen.findByRole('combobox', { name: '错误类别' })).toHaveTextContent(
      '上游鉴权失败（401/403）',
    );
    expect(screen.getByRole('checkbox', { name: '仅重试' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '仅主备切换' })).toBeChecked();
    expect(screen.getByRole('button', { name: '清除筛选（7）' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清除筛选（7）' }));
    await waitFor(() => expect(lastAccessCall()?.page).toBe(1));
    const call = lastAccessCall()!;
    expect(call.errorCategory).toBeUndefined();
    expect(call.retried).toBeUndefined();
    expect(call.failover).toBeUndefined();
    expect(call.accessKeyId).toBeUndefined();
    const location = screen.getByTestId('location').textContent || '';
    for (const key of ['errorCategory=', 'retried=', 'failover=', 'accessKey=', 'page=']) {
      expect(location).not.toContain(key);
    }
  });
});

describe('访问日志归因筛选 · 分页与参数清理', () => {
  it('修改归因筛选回到第 1 页并清除 openAttribution', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({ total: 120, page: 3, totalPages: 3, items: [makeAccessLog()] }),
    );
    renderAccess('/logs?tab=access&kind=ai&page=3&openAttribution=1');
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 3 })),
    );
    await user.click(screen.getByRole('checkbox', { name: '仅重试' }));
    await waitFor(() =>
      expect(apiMocks.accessLogs).toHaveBeenCalledWith(
        expect.objectContaining({ retried: true, page: 1 }),
      ),
    );
    const location = screen.getByTestId('location').textContent || '';
    expect(location).toContain('retried=1');
    expect(location).not.toContain('page=3');
    expect(location).not.toContain('openAttribution=');
  });

  it('非法归因 URL 值忽略并 replace 清理，不传给后端', async () => {
    renderAccess(
      '/logs?tab=access&kind=ai&errorCategory=bogus&retried=true&failover=0&openAttribution=0',
    );
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    const call = lastAccessCall()!;
    expect(call.errorCategory).toBeUndefined();
    expect(call.retried).toBeUndefined();
    expect(call.failover).toBeUndefined();
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      for (const key of ['errorCategory=', 'retried=', 'failover=', 'openAttribution=']) {
        expect(search).not.toContain(key);
      }
    });
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });

  it('errorCategory=all 视为未筛选并清理 URL', async () => {
    renderAccess('/logs?tab=access&kind=ai&errorCategory=all');
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    expect(lastAccessCall()?.errorCategory).toBeUndefined();
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).not.toContain('errorCategory='),
    );
  });
});

describe('访问日志归因掩码', () => {
  it('详情访问密钥行追加掩码，detail 兜底解析且不显示原始键', async () => {
    const sheet = await openDetail(
      makeAccessLog({
        id: 601,
        accessKeyId: 1,
        accessKeyName: '主密钥',
        accessKeyMask: '****abcd',
        detail: { access_key_id: 1, access_key_name: '主密钥', access_key_mask: '****abcd' },
      }),
    );
    expect(detailMap(sheet)['访问密钥（聚合）']).toBe('主密钥 (#1) · ****abcd');
    expect(detailLabels(sheet)).not.toContain('access_key_mask');
    cleanup();

    const legacy = await openDetail(
      makeAccessLog({
        id: 602,
        detail: { access_key_id: 2, access_key_name: '历史密钥', access_key_mask: '****wxyz' },
      }),
    );
    expect(detailMap(legacy)['访问密钥（聚合）']).toBe('历史密钥 (#2) · ****wxyz');
    expect(detailLabels(legacy)).not.toContain('access_key_mask');
  });

  it('列表访问密钥列显示掩码并向 title 追加掩码', async () => {
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({
        items: [
          makeAccessLog({
            id: 603,
            accessKeyId: 1,
            accessKeyName: '主密钥',
            accessKeyMask: '****abcd',
          }),
        ],
      }),
    );
    renderAccess();
    const table = await screen.findByTestId('access-logs-table');
    await screen.findByText('****abcd');
    const row = within(table)
      .getAllByRole('row')
      .find((node) => within(node).queryByText('主密钥'));
    expect(within(row as HTMLElement).getByText('主密钥')).toHaveAttribute(
      'title',
      '主密钥 (#1) · ****abcd',
    );
  });
});

describe('openAttribution 采样跳转自动打开', () => {
  it('单条 AI 命中自动打开详情并 replace 清理 openAttribution', async () => {
    const user = userEvent.setup();
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({ items: [makeAiAccessLog({ id: 701 })] }),
    );
    apiMocks.accessLogAttribution.mockRejectedValue(
      new ApiError({ message: '该日志没有失败链路归因数据', status: 422 }),
    );
    renderAccess('/logs?tab=access&range=24h&accessQ=req-1&fromSample=1&openAttribution=1');

    const sheet = await screen.findByTestId('sheet-access-log');
    expect(within(sheet).getByText('访问日志详情')).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.accessLogAttribution).toHaveBeenCalledWith(701));
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('openAttribution');
      expect(search).toContain('accessQ=req-1');
      expect(search).toContain('fromSample=1');
      expect(search).toContain('range=24h');
    });
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');

    await user.click(within(sheet).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('sheet-access-log')).not.toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: '查看访问日志 #701' }).length).toBeGreaterThan(0);
  });

  it('多条 AI 结果不自动打开但仍清理 openAttribution', async () => {
    apiMocks.accessLogs.mockResolvedValue(
      makeAccessPage({
        items: [makeAiAccessLog({ id: 801 }), makeAiAccessLog({ id: 802 })],
        total: 2,
      }),
    );
    renderAccess('/logs?tab=access&accessQ=dup&openAttribution=1');
    await waitFor(() => expect(apiMocks.accessLogs).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).not.toContain('openAttribution'),
    );
    expect(screen.queryByTestId('sheet-access-log')).not.toBeInTheDocument();
    expect(apiMocks.accessLogAttribution).not.toHaveBeenCalled();
  });
});

describe('openAttribution 不自动打开场景', () => {
  it('0 条命中不自动打开，清理参数并沿用 fromSample 空态', async () => {
    apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [], total: 0 }));
    renderAccess('/logs?tab=access&accessQ=missing&fromSample=1&openAttribution=1');
    expect(
      (await screen.findAllByText('没有匹配的访问日志；该请求可能已超过访问日志保留期。')).length,
    ).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).not.toContain('openAttribution'),
    );
    expect(screen.queryByTestId('sheet-access-log')).not.toBeInTheDocument();
    expect(apiMocks.accessLogAttribution).not.toHaveBeenCalled();
  });

  it('单条非 AI 日志不自动打开，仍清理参数', async () => {
    apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [makeAccessLog({ id: 901 })] }));
    renderAccess('/logs?tab=access&accessQ=sub&openAttribution=1');
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).not.toContain('openAttribution'),
    );
    expect(screen.queryByTestId('sheet-access-log')).not.toBeInTheDocument();
    expect(apiMocks.accessLogAttribution).not.toHaveBeenCalled();
  });
});
