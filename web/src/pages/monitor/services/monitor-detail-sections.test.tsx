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
  });

  it('none 与未知结果不补猜原因', () => {
    expect(notificationText(notification('none', '不应显示'))).toBe(`最近通知：未发送 · ${TIME}`);
    expect(notificationText(notification('unknown', '不应显示'))).toBe(
      `最近通知：未发送 · ${TIME}`,
    );
  });
});

describe('最近通知渲染（M7）', () => {
  it('展示完整 detail，并带 title 与换行容器', () => {
    const text = `最近通知：发送失败（通知渠道投递失败，将重试） · ${TIME}`;
    renderWithProviders(
      <MonitorDetailNotification
        notification={notification('failed', '通知渠道投递失败，将重试')}
        loading={false}
      />,
    );
    const span = screen.getByText(text);
    expect(span).toHaveAttribute('title', text);
    expect(span).toHaveClass('min-w-0', 'break-words');
  });

  it('加载态文案保持', () => {
    renderWithProviders(<MonitorDetailNotification loading />);
    expect(screen.getByText('最近通知：加载中…')).toBeInTheDocument();
  });
});
