import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import {
  makeAccessLog,
  makeAccessPage,
  makeAiAccessLog,
  makeSettingsResponse,
  makeTraffic,
} from './logs-fixtures';
import { AccessLogsTab } from './access-logs-tab';

const apiMocks = vi.hoisted(() => ({
  accessLogs: vi.fn(),
  trafficStats: vi.fn(),
  settings: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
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

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockResolvedValue(makeTraffic());
  apiMocks.accessLogs.mockResolvedValue(makeAccessPage({ items: [makeAccessLog()] }));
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
    path: '/cc/demo-ai/api/hello',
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
  expect(rows['请求']).toBe('HEAD /cc/demo-ai/api/hello');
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
