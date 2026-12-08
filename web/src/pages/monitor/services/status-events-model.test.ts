import { describe, expect, it } from 'vitest';
import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import {
  eventNextOptions,
  eventStatusLabel,
  fromLocalInput,
  groupEvents,
  groupWindows,
  maintenanceStatusLabel,
  scopeError,
  scopeText,
  toLocalInput,
  validateEventTitle,
  validateWindowDraft,
} from './status-events-model';

function event(status: B4StatusEventView['status']): B4StatusEventView {
  return {
    id: 1,
    title: '事件',
    status,
    statusLabel: eventStatusLabel(status),
    scopeType: 'all',
    scopeMonitorIds: [],
    scopeGroup: '',
    scopeLabel: '全部服务',
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
    resolvedAt: null,
    updates: [],
    updateCount: 0,
    latestNote: '',
    latestAt: '2026-12-08T00:00:00.000Z',
  };
}

function window(status: B4MaintenanceWindowView['status']): B4MaintenanceWindowView {
  return {
    id: 1,
    title: '维护',
    scopeType: 'all',
    scopeMonitorIds: [],
    scopeGroup: '',
    scopeLabel: '全部服务',
    startsAt: '2026-12-08T00:00:00.000Z',
    endsAt: '2026-12-08T01:00:00.000Z',
    note: '',
    status,
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
  };
}

describe('事件与维护模型', () => {
  it('状态只向前：允许跳级，已恢复无后续', () => {
    expect(eventNextOptions('investigating')).toEqual([
      'investigating',
      'identified',
      'monitoring',
      'resolved',
    ]);
    expect(eventNextOptions('identified')).toEqual(['identified', 'monitoring', 'resolved']);
    expect(eventNextOptions('resolved')).toEqual([]);
    expect(eventStatusLabel('monitoring')).toBe('监控中');
  });

  it('分区：进行中/已恢复、进行中/即将开始/已结束', () => {
    const events = groupEvents([event('investigating'), event('resolved')]);
    expect(events.active).toHaveLength(1);
    expect(events.resolved).toHaveLength(1);
    const windows = groupWindows([window('active'), window('upcoming'), window('ended')]);
    expect(windows.active).toHaveLength(1);
    expect(windows.upcoming).toHaveLength(1);
    expect(windows.ended).toHaveLength(1);
    expect(maintenanceStatusLabel('upcoming')).toBe('即将开始');
  });

  it('范围文案与校验', () => {
    expect(scopeText('all', [], '')).toBe('全部服务');
    expect(scopeText('monitors', [1, 2], '')).toBe('2 个服务');
    expect(scopeText('group', [], 'g1')).toBe('分组「g1」');
    expect(scopeError({ scopeType: 'monitors', scopeMonitorIds: [], scopeGroup: '' })).toBe(
      '请选择至少一个服务',
    );
    expect(scopeError({ scopeType: 'group', scopeMonitorIds: [], scopeGroup: '' })).toBe(
      '请选择分组',
    );
    expect(scopeError({ scopeType: 'all', scopeMonitorIds: [], scopeGroup: '' })).toBeNull();
  });

  it('时间：本地输入与 ISO 互转；窗口校验', () => {
    const iso = fromLocalInput('2026-12-08T10:00');
    expect(iso).toMatch(/^2026-12-08T/);
    expect(toLocalInput(iso as string)).toBe('2026-12-08T10:00');
    expect(fromLocalInput('')).toBeNull();
    const now = Date.parse('2026-12-08T00:00:00.000Z');
    expect(
      validateWindowDraft(
        { title: 'x', startsAt: '2026-12-08T10:00', endsAt: '2026-12-08T09:00', note: '' },
        now,
      ),
    ).toMatchObject({ endsAt: '结束时间需晚于开始时间' });
    expect(
      validateWindowDraft(
        { title: 'x', startsAt: '2026-12-07T10:00', endsAt: '2026-12-07T11:00', note: '' },
        Date.parse('2026-12-08T00:00:00.000Z'),
      ),
    ).toMatchObject({ endsAt: '结束时间需晚于当前时间' });
    expect(validateEventTitle('a\u0001')).toBe('标题不能包含控制字符');
  });
});
