import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import type { MonitorLastNotification } from '../monitor-types';
import { MonitorDetailNotification, notificationText } from './monitor-detail-sections';
import { formatHeartbeatTime } from './services-model';

const AT = '2026-12-08T00:00:00.000Z';
const TIME = formatHeartbeatTime(AT);

function notification(
  result: string,
  detail = '',
  at: string | null = AT,
): MonitorLastNotification {
  return { result, detail, at } as unknown as MonitorLastNotification;
}

describe('最近通知文案（M7）', () => {
  it('加载/无记录/成功与 sent', () => {
    expect(notificationText(undefined, true)).toBe('最近通知：加载中…');
    expect(notificationText(undefined, false)).toBe('最近通知：未发送');
    expect(notificationText(notification('success'))).toBe(`最近通知：发送成功 · ${TIME}`);
    expect(notificationText(notification('sent'))).toBe(`最近通知：发送成功 · ${TIME}`);
    expect(notificationText(notification('success', '忽略', null))).toBe('最近通知：发送成功');
  });

  it('失败与跳过使用服务端 detail，空 detail 只显示结果与时间', () => {
    expect(notificationText(notification('failed', '通知渠道投递失败，将重试'))).toBe(
      `最近通知：发送失败（通知渠道投递失败，将重试） · ${TIME}`,
    );
    expect(notificationText(notification('failed', ''))).toBe(`最近通知：发送失败 · ${TIME}`);
    expect(notificationText(notification('failed', '  '))).toBe(`最近通知：发送失败 · ${TIME}`);
    expect(notificationText(notification('skipped', '维护中，未发送通知'))).toBe(
      `最近通知：未发送（维护中，未发送通知） · ${TIME}`,
    );
    expect(notificationText(notification('skipped', ''))).toBe(`最近通知：未发送 · ${TIME}`);
    expect(notificationText(notification('skipped', ''))).not.toContain('通知开关关闭');
    expect(notificationText(notification('skipped', '  '))).toBe(`最近通知：未发送 · ${TIME}`);
  });

  it('skipped 逐项展示服务端已知跳过原因，不出现固定「通知开关关闭」', () => {
    const reasons = [
      '没有启用且订阅服务通知的渠道',
      '通知冷却中，稍后补发',
      '监控项通知已关闭',
      '维护中，未发送通知',
      '维护中恢复，未发送通知',
      '首次成功，未发送通知',
    ];
    for (const detail of reasons) {
      const text = notificationText(notification('skipped', detail));
      expect(text).toBe(`最近通知：未发送（${detail}） · ${TIME}`);
      expect(text).toContain(detail);
      expect(text).not.toContain('通知开关关闭');
    }
    expect(notificationText(notification('skipped', '没有启用且订阅服务通知的渠道', null))).toBe(
      '最近通知：未发送（没有启用且订阅服务通知的渠道）',
    );
  });

  it('failed 忽略无效/空白 detail，success/sent 忽略 detail', () => {
    expect(notificationText(notification('failed', '   '))).toBe(`最近通知：发送失败 · ${TIME}`);
    expect(notificationText(notification('sent', '不应显示'))).toBe(`最近通知：发送成功 · ${TIME}`);
  });

  it('none 与未知结果不补猜原因', () => {
    expect(notificationText(notification('none', '不应显示'))).toBe(`最近通知：未发送 · ${TIME}`);
    expect(notificationText(notification('unknown', '不应显示'))).toBe(
      `最近通知：未发送 · ${TIME}`,
    );
  });
});

describe('最近通知渲染：detail 与安全', () => {
  it('展示完整 detail，并带 title 与换行容器', () => {
    const text = `最近通知：发送失败（通知渠道投递失败，将重试） · ${TIME}`;
    renderWithProviders(
      <MonitorDetailNotification
        notification={notification('failed', '通知渠道投递失败，将重试')}
        loading={false}
      />,
    );
    const line = screen.getByTestId('monitor-last-notification');
    expect(line).toHaveClass(
      'flex',
      'flex-wrap',
      'items-center',
      'gap-2',
      'border-t',
      'border-border-soft',
      'pt-3',
    );
    const span = screen.getByText(text);
    expect(span).toHaveAttribute('title', text);
    expect(span).toHaveClass('min-w-0', 'flex-1', 'break-words', '[overflow-wrap:anywhere]');
    const link = screen.getByRole('link', { name: '通知设置' });
    expect(link).toHaveClass('shrink-0', 'ml-auto');
  });

  it('长 detail 完整展示并带 title，纯文本渲染不解析 HTML', () => {
    const detail = `维护中，未发送通知 ${'超长原因'.repeat(40)} <img src=x onerror="alert(1)">`;
    const text = `最近通知：未发送（${detail}） · ${TIME}`;
    const { container } = renderWithProviders(
      <MonitorDetailNotification notification={notification('skipped', detail)} loading={false} />,
    );
    const span = screen.getByText(text);
    expect(span).toHaveAttribute('title', text);
    expect(span.textContent).toBe(text);
    expect(span).toHaveClass('min-w-0', 'flex-1', 'break-words', '[overflow-wrap:anywhere]');
    expect(container.querySelector('img')).toBeNull();
    expect(span.querySelector('img')).toBeNull();
  });

  it('空 detail 显示通用未发送且不编造原因', () => {
    renderWithProviders(
      <MonitorDetailNotification notification={notification('skipped', '')} loading={false} />,
    );
    const span = screen.getByText(`最近通知：未发送 · ${TIME}`);
    expect(span.textContent).not.toContain('（');
    expect(span.textContent).not.toContain('通知开关关闭');
  });
});

describe('最近通知渲染：空结果与加载态', () => {
  it('none 与未知结果忽略 detail 文案', () => {
    const { unmount } = renderWithProviders(
      <MonitorDetailNotification notification={notification('none', '不应显示')} loading={false} />,
    );
    expect(screen.getByText(`最近通知：未发送 · ${TIME}`)).toBeInTheDocument();
    expect(screen.queryByText(/不应显示/)).not.toBeInTheDocument();
    unmount();
    renderWithProviders(
      <MonitorDetailNotification
        notification={notification('unknown', '不应显示')}
        loading={false}
      />,
    );
    expect(screen.getByText(`最近通知：未发送 · ${TIME}`)).toBeInTheDocument();
    expect(screen.queryByText(/不应显示/)).not.toBeInTheDocument();
  });

  it('加载态文案与读屏状态保持', () => {
    renderWithProviders(<MonitorDetailNotification loading />);
    const span = screen.getByText('最近通知：加载中…');
    expect(span).toHaveAttribute('role', 'status');
    expect(span).toHaveAttribute('title', '最近通知：加载中…');
    expect(screen.getByTestId('monitor-last-notification')).toBeInTheDocument();
  });
});
