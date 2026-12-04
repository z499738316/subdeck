import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HostCard, type HostCardActions } from './host-card';
import { formatHostDateTime } from './hosts-model';
import { makeHost, makeLastUpgrade, makeSample } from './hosts-test-fixtures';

function makeActions(): HostCardActions {
  return {
    onCopyShort: vi.fn(),
    onCopyFull: vi.fn(),
    onAccess: vi.fn(),
    onHistory: vi.fn(),
    onEdit: vi.fn(),
    onRotate: vi.fn(),
    onDelete: vi.fn(),
  };
}

const actions = makeActions();
const originalLocation = window.location;

function setHttpsLocation() {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: 'https://panel.example.com',
      pathname: '/deck/monitor/hosts',
      protocol: 'https:',
    },
  });
}

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

function renderCard(host = makeHost({ expiresAt: '2099-12-31' }), latestVersion = '') {
  return render(<HostCard host={host} actions={actions} latestVersion={latestVersion} />);
}

function localDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

it('六段槽位与卡片状态属性', () => {
  const { container } = renderCard();
  const card = screen.getByTestId('host-card-1');
  expect(card).toHaveAttribute('data-kind', 'host');
  expect(card).toHaveAttribute('data-status', 'online');
  expect(card).toHaveAttribute('data-data-state', 'normal');
  expect(card).toHaveAttribute('aria-label', '主机 debian-lab，在线');
  expect(container.querySelectorAll('[data-slot]')).toHaveLength(6);
});

it('在线卡指标、核心数、负载与块状条', () => {
  renderCard();
  expect(screen.getByTestId('host-cpu')).toHaveTextContent('58%');
  expect(screen.getByTestId('host-cpu-cores')).toHaveTextContent('4 核');
  expect(screen.getByTestId('host-mem')).toHaveTextContent('51%');
  expect(screen.getByTestId('host-mem-detail')).toHaveTextContent('8.2 GB / 16 GB');
  expect(screen.getByTestId('host-disk')).toHaveTextContent('24%');
  expect(screen.getByTestId('host-disk-detail')).toHaveTextContent('120 GB / 500 GB');
  expect(screen.getByTestId('host-disk-fs')).toHaveTextContent('根分区 /');
  expect(screen.getByTestId('host-load')).toHaveTextContent('0.42');
  expect(screen.getByTestId('host-load')).toHaveAttribute(
    'title',
    '1 分钟 0.42 · 5 分钟 0.38 · 15 分钟 0.35',
  );
  expect(screen.getByTestId('host-bar-cpu')).toHaveAttribute('data-percent', '58');
  expect(screen.getByTestId('host-bar-mem')).toHaveAttribute('data-percent', '51');
  expect(screen.getByTestId('host-bar-disk')).toHaveAttribute('data-percent', '24');
});

it('系统、网络与可选区字段', () => {
  renderCard();
  expect(screen.getByTestId('host-virt')).toHaveTextContent('KVM');
  expect(screen.getByTestId('host-ip-line')).toHaveAttribute('title', '上报 IP 192.168.1.21 · lab');
  expect(screen.getByTestId('host-net-up')).toHaveTextContent('2.1');
  expect(screen.getByTestId('host-net-down')).toHaveTextContent('1.4');
  expect(screen.getByTestId('host-net-out')).toHaveTextContent('14.8 GB');
  expect(screen.getByTestId('host-net-in')).toHaveTextContent('28 GB');
  expect(screen.getByTestId('host-optional')).toHaveAttribute('data-state', 'ready');
  expect(screen.getByTestId('host-latency')).toHaveTextContent('12 ms');
  expect(screen.getByTestId('host-loss')).toHaveTextContent('0.0%');
});

it('网络区无曲线/图例与曲线空态文案，实时值与累计保留', () => {
  const { container } = renderCard(
    makeHost({ series: { down: Array(60).fill(null), up: Array(60).fill(null) } }),
  );
  expect(container.querySelector('.host-net-chart')).toBeNull();
  expect(container.querySelector('.host-net-legend')).toBeNull();
  expect(screen.queryByText('暂无最近数据')).not.toBeInTheDocument();
  expect(screen.queryByText('正在积累数据')).not.toBeInTheDocument();
  expect(screen.queryByText('等待首次上报')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-net-up')).toBeInTheDocument();
  expect(screen.getByTestId('host-net-down')).toBeInTheDocument();
  expect(screen.getByTestId('host-net-out')).toBeInTheDocument();
  expect(screen.getByTestId('host-net-in')).toBeInTheDocument();
});

it('CPU 核心数缺失为 —，不写 0 核；虚拟化未知/缺失', () => {
  renderCard(
    makeHost({ last: makeSample({ cpuCores: null, virt: 'unknown' }), expiresAt: null, tags: [] }),
  );
  expect(screen.getByTestId('host-cpu-cores')).toHaveTextContent('—');
  expect(screen.queryByText('0 核')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-virt')).toHaveTextContent('未知');

  cleanup();
  renderCard(makeHost({ id: 2, last: makeSample({ virt: null }), expiresAt: null, tags: [] }));
  expect(screen.getByTestId('host-virt')).toHaveTextContent('—');
});

it('探测条 3 格；0 响应延迟 —、丢包 100.0%、3 格全丢失', () => {
  renderCard(
    makeHost({
      last: makeSample({ latencyMs: null, packetLossPct: 100 }),
      expiresAt: null,
      tags: [],
    }),
  );
  expect(screen.getByTestId('host-latency')).toHaveTextContent('—');
  expect(screen.getByTestId('host-loss')).toHaveTextContent('100.0%');
  const probe = screen.getByTestId('host-probe-bar');
  expect(probe).toHaveAttribute('data-received', '0');
  expect(probe).toHaveAttribute('data-lost', '3');
  expect(probe.children).toHaveLength(3);
  expect(probe.querySelectorAll('i[data-result="lost"]')).toHaveLength(3);
});

it('部分响应 2/3', () => {
  renderCard(makeHost({ last: makeSample({ latencyMs: 8, packetLossPct: 33.3 }) }));
  const probe = screen.getByTestId('host-probe-bar');
  expect(probe).toHaveAttribute('data-received', '2');
  expect(probe).toHaveAttribute('data-lost', '1');
  expect(screen.getByTestId('host-loss')).toHaveTextContent('33.3%');
});

it('到期剩 N 天/今天到期/已过期与空', () => {
  renderCard(makeHost({ expiresAt: localDate(10) }));
  expect(screen.getByTestId('host-expiry-status')).toHaveTextContent('剩 10 天');

  cleanup();
  renderCard(makeHost({ id: 2, expiresAt: localDate(0) }));
  expect(screen.getByTestId('host-expiry-status')).toHaveTextContent('今天到期');

  cleanup();
  renderCard(makeHost({ id: 3, expiresAt: localDate(-1) }));
  expect(screen.getByTestId('host-expiry-status')).toHaveTextContent('已过期');

  cleanup();
  renderCard(makeHost({ id: 4, expiresAt: null }));
  expect(screen.getByTestId('host-expiry')).toHaveTextContent('—');
  expect(screen.queryByTestId('host-expiry-status')).not.toBeInTheDocument();
});

it('标签 0/1/3 个，最多渲染 3 个 chip', () => {
  renderCard(makeHost({ tags: [] }));
  expect(screen.getByTestId('host-tags')).toHaveTextContent('—');

  cleanup();
  renderCard(makeHost({ id: 2, tags: ['主力'] }));
  expect(screen.getByTestId('host-tag-0')).toHaveTextContent('主力');

  cleanup();
  renderCard(makeHost({ id: 3, tags: ['a', 'b', 'c', 'd'] }));
  expect(screen.getByTestId('host-tag-0')).toBeInTheDocument();
  expect(screen.getByTestId('host-tag-2')).toBeInTheDocument();
  expect(screen.queryByTestId('host-tag-3')).not.toBeInTheDocument();
});

it('待接入：采集字段 —、data-state none、尚未上报、agent —', () => {
  const { container } = render(
    <HostCard
      host={makeHost({
        status: 'pending',
        group: '',
        last: null,
        lastSeenAt: null,
        agentVersion: '',
        expiresAt: null,
        tags: [],
      })}
      actions={actions}
    />,
  );
  const card = screen.getByTestId('host-card-1');
  expect(card).toHaveAttribute('data-status', 'pending');
  expect(card).toHaveAttribute('data-data-state', 'none');
  expect(screen.getByTestId('host-cpu')).toHaveTextContent('—');
  expect(screen.getByTestId('host-virt')).toHaveTextContent('—');
  expect(screen.getByTestId('host-net-up')).toHaveTextContent('—');
  expect(screen.getByTestId('host-latency')).toHaveTextContent('—');
  expect(screen.getByTestId('host-last-report')).toHaveTextContent('尚未上报');
  expect(screen.getByTestId('host-ip-line')).toHaveTextContent('未分组 · 尚无上报');
  expect(screen.getByTestId('host-agent-version')).toHaveTextContent('agent —');
  expect(screen.queryByTestId('host-agent-upgrade')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-optional')).toHaveAttribute('data-state', 'empty');
  expect(container.querySelectorAll('[data-slot]')).toHaveLength(6);
});

it('离线保留最后值并标数据陈旧', () => {
  renderCard(makeHost({ status: 'offline' }));
  expect(screen.getByTestId('host-card-1')).toHaveAttribute('data-status', 'offline');
  expect(screen.getByTestId('host-card-1')).toHaveAttribute('data-data-state', 'normal');
  expect(screen.getByTestId('host-cpu')).toHaveTextContent('58%');
  expect(screen.getByTestId('host-last-report')).toHaveTextContent('数据陈旧');
});

describe('采集器版本段文本', () => {
  it('低版本：agent 当前 · 可升级 最新，状态徽标保留', () => {
    renderCard(makeHost({ agentVersion: '2.8.1' }), '2.8.2');
    const version = screen.getByTestId('host-agent-version');
    expect(version).toHaveTextContent('agent 2.8.1 · 可升级 2.8.2');
    expect(version).toHaveAttribute('data-state', 'upgrade');
    expect(version).toHaveAttribute('data-version', '2.8.1');
    expect(version).toHaveAttribute('title', '采集器可升级：当前 2.8.1，最新 2.8.2');
    const upgrade = screen.getByTestId('host-agent-upgrade');
    expect(upgrade).toHaveAttribute('data-current-version', '2.8.1');
    expect(upgrade).toHaveAttribute('data-latest-version', '2.8.2');
    expect(screen.queryByTestId('host-upgrade-badge')).not.toBeInTheDocument();
    expect(screen.getByText('在线')).toBeInTheDocument();
  });

  it('同版本：只显示 agent 版本，无升级后缀', () => {
    renderCard(makeHost({ agentVersion: '2.8.2' }), '2.8.2');
    const version = screen.getByTestId('host-agent-version');
    expect(version).toHaveTextContent('agent 2.8.2');
    expect(version).not.toHaveTextContent('可升级');
    expect(version).toHaveAttribute('data-state', 'current');
    expect(version).toHaveAttribute('title', '采集器 2.8.2');
    expect(screen.queryByTestId('host-agent-upgrade')).not.toBeInTheDocument();
  });

  it('更高版本：只显示版本，不提示降级', () => {
    renderCard(makeHost({ agentVersion: '2.8.3' }), '2.8.2');
    const version = screen.getByTestId('host-agent-version');
    expect(version).toHaveTextContent('agent 2.8.3');
    expect(version).not.toHaveTextContent('可升级');
    expect(screen.queryByTestId('host-agent-upgrade')).not.toBeInTheDocument();
  });

  it('按数值比较三段版本：2.9.9 低于 2.10.0', () => {
    renderCard(makeHost({ agentVersion: '2.9.9' }), '2.10.0');
    expect(screen.getByTestId('host-agent-version')).toHaveTextContent(
      'agent 2.9.9 · 可升级 2.10.0',
    );
  });

  it.each(['', 'unknown', 'v2.8.1', '2.8', '2.8.1-beta', 'abc'])(
    '非法/缺失版本 %j 显示 agent —，不回显原始值',
    (agentVersion) => {
      const { container } = renderCard(makeHost({ agentVersion }), '2.8.2');
      const version = screen.getByTestId('host-agent-version');
      expect(version).toHaveTextContent('agent —');
      expect(version).toHaveAttribute('data-state', 'unknown');
      expect(screen.queryByTestId('host-agent-upgrade')).not.toBeInTheDocument();
      expect(container.textContent).not.toContain(agentVersion || 'unknown');
    },
  );
});

describe('采集器版本段边界与可访问性', () => {
  it('最新版本缺失/非法：合法主机版本照常显示，所有主机不显示可升级', () => {
    renderCard(makeHost({ agentVersion: '2.8.1' }), '');
    expect(screen.getByTestId('host-agent-version')).toHaveTextContent('agent 2.8.1');
    expect(screen.queryByTestId('host-agent-upgrade')).not.toBeInTheDocument();

    cleanup();
    renderCard(makeHost({ agentVersion: '2.8.1' }), 'latest');
    expect(screen.getByTestId('host-agent-version')).toHaveTextContent('agent 2.8.1');
    expect(screen.queryByTestId('host-agent-upgrade')).not.toBeInTheDocument();
  });

  it('离线但最近上报过低版本：仍显示可升级，状态徽标为离线', () => {
    renderCard(makeHost({ status: 'offline', agentVersion: '2.7.9' }), '2.8.2');
    expect(screen.getByTestId('host-agent-version')).toHaveTextContent(
      'agent 2.7.9 · 可升级 2.8.2',
    );
    expect(screen.getByText('离线')).toBeInTheDocument();
  });

  it('版本段不是按钮、不可聚焦，不插入 Tab 顺序', () => {
    renderCard(makeHost({ agentVersion: '2.8.1' }), '2.8.2');
    const version = screen.getByTestId('host-agent-version');
    expect(version.tagName).toBe('SPAN');
    expect(version).not.toHaveAttribute('tabindex');
    expect(version).not.toHaveAttribute('role');
  });
});

describe('自动升级只读标记', () => {
  const at = '2026-12-03T15:02:00+08:00';
  const time = formatHostDateTime(at);

  it('默认关：文本、data 属性、title；不是按钮/开关且不插入 Tab', () => {
    renderCard();
    const marker = screen.getByTestId('host-auto-update');
    expect(marker).toHaveTextContent('自动升级 关');
    expect(marker).toHaveAttribute('data-state', 'off');
    expect(marker).toHaveAttribute('data-last', 'none');
    expect(marker).toHaveAttribute('title', '自动升级关');
    expect(marker.tagName).toBe('SPAN');
    expect(marker).not.toHaveAttribute('tabindex');
    expect(marker).not.toHaveAttribute('role');
    expect(screen.queryByTestId('host-auto-update-failed')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('开、无记录：文本开，title 暂无升级记录', () => {
    renderCard(makeHost({ autoUpdate: true, lastUpgrade: null }));
    const marker = screen.getByTestId('host-auto-update');
    expect(marker).toHaveTextContent('自动升级 开');
    expect(marker).toHaveAttribute('data-state', 'on');
    expect(marker).toHaveAttribute('data-last', 'none');
    expect(marker).toHaveAttribute('title', '自动升级开 · 暂无升级记录');
  });

  it('开、最近成功：开无失败后缀，title 含 from/to/本地时间', () => {
    renderCard(makeHost({ autoUpdate: true, lastUpgrade: makeLastUpgrade({ at }) }));
    const marker = screen.getByTestId('host-auto-update');
    expect(marker).toHaveTextContent('自动升级 开');
    expect(marker).not.toHaveTextContent('失败');
    expect(marker).toHaveAttribute('data-last', 'success');
    expect(marker).toHaveAttribute('title', `自动升级开 · 最近升级成功：2.8.9 → 2.9.0（${time}）`);
  });
});

describe('自动升级标记失败与历史', () => {
  const at = '2026-12-03T15:02:00+08:00';
  const time = formatHostDateTime(at);

  it('开、最近失败：显示「· 失败」文字，title 含中文原因与时间', () => {
    renderCard(
      makeHost({
        autoUpdate: true,
        lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'hash_mismatch', at }),
      }),
    );
    const marker = screen.getByTestId('host-auto-update');
    expect(marker).toHaveTextContent('自动升级 开 · 失败');
    expect(marker).toHaveAttribute('data-state', 'on');
    expect(marker).toHaveAttribute('data-last', 'failed');
    expect(marker).toHaveAttribute('title', `自动升级开 · 最近升级失败：哈希校验失败（${time}）`);
    expect(screen.getByTestId('host-auto-update-failed')).toHaveTextContent('失败');
  });

  it('关、有历史结果：只显示关，不显示最近结果；data-last 保留真实结果', () => {
    renderCard(
      makeHost({
        autoUpdate: false,
        lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'timeout', at }),
      }),
    );
    const marker = screen.getByTestId('host-auto-update');
    expect(marker).toHaveTextContent('自动升级 关');
    expect(marker).not.toHaveTextContent('失败');
    expect(marker).toHaveAttribute('data-last', 'failed');
    expect(marker).toHaveAttribute('title', '自动升级关');
  });

  it('字段缺失防御：按关渲染，不报错；data-last 为 none', () => {
    renderCard(
      makeHost({
        autoUpdate: undefined as unknown as boolean,
        lastUpgrade: makeLastUpgrade({ result: 'success', at }),
      }),
    );
    const marker = screen.getByTestId('host-auto-update');
    expect(marker).toHaveTextContent('自动升级 关');
    expect(marker).toHaveAttribute('data-state', 'off');
    expect(marker).toHaveAttribute('data-last', 'none');
    expect(marker).toHaveAttribute('title', '自动升级关');
  });
});

describe('自动升级标记布局', () => {
  const at = '2026-12-03T15:02:00+08:00';

  it('标签行顺序：标签 → chips → 标记；aria-label 只标注标签容器', () => {
    renderCard(makeHost({ tags: ['主力', 'lab'] }));
    const marker = screen.getByTestId('host-auto-update');
    const tags = screen.getByTestId('host-tags');
    const row = marker.parentElement as HTMLElement;
    expect(row).not.toHaveAttribute('aria-label');
    expect(tags).toHaveAttribute('aria-label', '标签');
    expect(tags.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row).toHaveTextContent('标签');
  });

  it('所有状态组合不改变六段槽位', () => {
    const { container } = renderCard(
      makeHost({ autoUpdate: true, lastUpgrade: makeLastUpgrade({ result: 'failed', at }) }),
    );
    expect(container.querySelectorAll('[data-slot]')).toHaveLength(6);
    expect(container.querySelector('[data-slot="optional"]')).toContainElement(
      screen.getByTestId('host-auto-update'),
    );
  });
});

describe('底部操作行', () => {
  it('图标按钮：HTTP 下复制图标禁用并说明需要 HTTPS', () => {
    const { container } = renderCard();
    const head = container.querySelector('[data-slot="head"]') as HTMLElement;
    expect(within(head).queryByTestId('host-menu')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('host-menu')).toHaveLength(1);

    const copy = screen.getByTestId('host-copy-short');
    expect(copy).toHaveAttribute('aria-label', '复制短命令：debian-lab');
    expect(copy).toHaveAttribute('title', '短命令需要 HTTPS');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('data-state', 'https');
    expect(copy).toHaveAttribute('data-disabled-reason', 'https');
    const describedBy = copy.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? '')).toHaveTextContent(
      '短命令需要 HTTPS；可在「更多」菜单或接入信息复制完整安装命令。',
    );
    expect(screen.queryByTestId('host-copy-install')).not.toBeInTheDocument();

    const access = screen.getByTestId('host-access');
    expect(access).toHaveAttribute('aria-label', '接入信息：debian-lab');
    expect(access).toHaveAttribute('title', '接入信息');
    const more = screen.getByTestId('host-menu');
    expect(more).toHaveAttribute('aria-label', '更多操作：debian-lab');
    expect(more).toHaveAttribute('title', '更多操作');
    for (const button of [copy, access, more]) {
      expect(button.querySelector('svg')).not.toBeNull();
    }
    expect(screen.queryByText('复制安装命令')).not.toBeInTheDocument();
    expect(screen.queryByText('接入信息')).not.toBeInTheDocument();
  });

  it('HTTPS：复制图标默认可用；生成中 loading 禁用且 aria-busy；成功显示 Check', () => {
    setHttpsLocation();
    const { rerender } = render(<HostCard host={makeHost()} actions={actions} />);
    const copy = screen.getByTestId('host-copy-short');
    expect(copy).toBeEnabled();
    expect(copy).toHaveAttribute(
      'title',
      '复制短命令（兼容 root/sudo；30 分钟内有效，仅能成功打开一次；勿在聊天或浏览器预览，打开即消耗；生成后直接到终端执行；重新生成会立即作废旧链接，勿重复生成）',
    );
    expect(copy).toHaveAttribute('data-state', 'idle');
    expect(copy).not.toHaveAttribute('aria-describedby');

    rerender(<HostCard host={makeHost()} actions={actions} copying />);
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('aria-busy', 'true');
    expect(copy).toHaveAttribute('data-state', 'loading');
    expect(copy).toHaveAttribute('title', '正在生成短命令…');
    expect(copy.querySelector('.animate-spin')).not.toBeNull();

    rerender(<HostCard host={makeHost()} actions={actions} copying={false} copied />);
    expect(copy).toHaveAttribute('data-state', 'copied');
    expect(copy.querySelector('.text-success')).not.toBeNull();
  });
});

describe('更多菜单', () => {
  it('复制完整命令/编辑/轮换 token/删除主机，无接入信息，删除前分隔', async () => {
    const handlers = makeActions();
    const user = userEvent.setup();
    render(<HostCard host={makeHost()} actions={handlers} />);
    await user.click(screen.getByTestId('host-menu'));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      '复制完整命令',
      '编辑',
      '轮换 token',
      '删除主机',
    ]);
    expect(screen.queryByRole('menuitem', { name: '接入信息' })).not.toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();

    await user.click(screen.getByTestId('host-menu-copy-full'));
    expect(handlers.onCopyFull).toHaveBeenCalledWith(makeHost());

    await user.click(screen.getByTestId('host-menu'));
    await user.click(await screen.findByTestId('host-menu-edit'));
    expect(handlers.onEdit).toHaveBeenCalledWith(makeHost());

    await user.click(screen.getByTestId('host-menu'));
    await user.click(await screen.findByTestId('host-menu-rotate'));
    expect(handlers.onRotate).toHaveBeenCalled();

    await user.click(screen.getByTestId('host-menu'));
    await user.click(await screen.findByTestId('host-menu-delete'));
    expect(handlers.onDelete).toHaveBeenCalled();
  });
});

it('历史入口为第 3 枚图标，aria-label 含主机名', () => {
  renderCard();
  const history = screen.getByTestId('host-history');
  expect(history).toHaveAttribute('aria-label', '历史：debian-lab');
  expect(history).toHaveAttribute('title', '历史');
  expect(history.querySelector('svg')).not.toBeNull();
  const buttons = screen.getByTestId('host-actions').querySelectorAll('button');
  expect([...buttons].map((button) => button.dataset.testid)).toEqual([
    'host-copy-short',
    'host-access',
    'host-history',
    'host-menu',
  ]);
});
