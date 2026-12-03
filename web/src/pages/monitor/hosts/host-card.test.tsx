import { expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { HostCard, type HostCardActions } from './host-card';
import { makeHost, makeSample } from './hosts-test-fixtures';

const actions: HostCardActions = {
  onCopyInstall: () => undefined,
  onAccess: () => undefined,
  onEdit: () => undefined,
  onRotate: () => undefined,
  onDelete: () => undefined,
};

function renderCard(host = makeHost({ expiresAt: '2099-12-31' })) {
  return render(<HostCard host={host} actions={actions} />);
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
  expect(screen.getByTestId('host-net-up')).toHaveTextContent('2.1');
  expect(screen.getByTestId('host-net-down')).toHaveTextContent('1.4');
  expect(screen.getByTestId('host-net-out')).toHaveTextContent('14.8 GB');
  expect(screen.getByTestId('host-net-in')).toHaveTextContent('28 GB');
  expect(screen.getByTestId('host-optional')).toHaveAttribute('data-state', 'ready');
  expect(screen.getByTestId('host-latency')).toHaveTextContent('12 ms');
  expect(screen.getByTestId('host-loss')).toHaveTextContent('0.0%');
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

it('待接入：采集字段 —、data-state none、尚未上报', () => {
  const { container } = render(
    <HostCard
      host={makeHost({
        status: 'pending',
        last: null,
        lastSeenAt: null,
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

it('网络曲线空态/积累态与文本替代', () => {
  render(
    <HostCard
      host={makeHost({ series: { down: Array(60).fill(null), up: Array(60).fill(null) } })}
      actions={actions}
    />,
  );
  expect(screen.getByTestId('host-net-chart')).toHaveTextContent('暂无最近数据');

  cleanup();
  render(
    <HostCard
      host={makeHost({
        id: 2,
        series: {
          down: [null, 1024, ...Array(58).fill(null)] as (number | null)[],
          up: Array(60).fill(null),
        },
      })}
      actions={actions}
    />,
  );
  expect(screen.getByTestId('host-net-chart')).toHaveTextContent('正在积累数据');

  cleanup();
  render(<HostCard host={makeHost({ id: 3 })} actions={actions} />);
  const chart = screen.getByTestId('host-net-chart');
  expect(chart).toHaveAttribute('role', 'img');
  expect(chart.getAttribute('aria-label')).toContain('下行当前');
  expect(chart.getAttribute('aria-label')).toContain('最低');
  expect(chart.getAttribute('aria-label')).toContain('最高');
  expect(chart.querySelector('svg')).toBeInTheDocument();
});
