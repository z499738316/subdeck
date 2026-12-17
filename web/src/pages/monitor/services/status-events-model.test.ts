import { describe, expect, it } from 'vitest';
import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import {
  eventNextOptions,
  eventStatusLabel,
  existingMonitorIds,
  fromLocalInput,
  groupEvents,
  groupWindows,
  maintenanceStatusLabel,
  prepareScope,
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
});

describe('事件与维护模型 · 范围校验选项', () => {
  it('范围校验选项：允许全部删除的空范围，校验分组存在', () => {
    const empty: Parameters<typeof scopeError>[0] = {
      scopeType: 'monitors',
      scopeMonitorIds: [],
      scopeGroup: '',
    };
    expect(scopeError(empty, { allowEmptyDeleted: true })).toBeNull();
    expect(scopeError(empty, { allowEmptyDeleted: false })).toBe('请选择至少一个服务');
    expect(
      scopeError(
        { scopeType: 'group', scopeMonitorIds: [], scopeGroup: 'old-group' },
        { groups: ['new-group'] },
      ),
    ).toBe('分组不存在，请重新选择');
    expect(
      scopeError(
        { scopeType: 'group', scopeMonitorIds: [], scopeGroup: 'new-group' },
        { groups: ['new-group'] },
      ),
    ).toBeNull();
    expect(
      scopeError(
        { scopeType: 'group', scopeMonitorIds: [], scopeGroup: '' },
        { groups: ['new-group'] },
      ),
    ).toBe('请选择分组');
  });
});

describe('事件与维护模型 · 编辑态范围准备', () => {
  it('编辑态范围准备：剔除已删除监控并统计缺失数', () => {
    const partial = prepareScope(
      { scopeType: 'monitors', scopeMonitorIds: [1, 2, 2], scopeGroup: '' },
      [{ id: 2 }, { id: 3 }],
    );
    expect(partial.scope.scopeMonitorIds).toEqual([2]);
    expect(partial.missingCount).toBe(1);
    expect(partial.retainedCount).toBe(1);
    expect(partial.persistedUnavailable).toBe(false);

    const allGone = prepareScope(
      { scopeType: 'monitors', scopeMonitorIds: [1, 2], scopeGroup: '' },
      [{ id: 3 }],
    );
    expect(allGone.scope).toEqual({
      scopeType: 'monitors',
      scopeMonitorIds: [],
      scopeGroup: '',
    });
    expect(allGone.missingCount).toBe(2);
    expect(allGone.retainedCount).toBe(0);
    expect(allGone.persistedUnavailable).toBe(false);

    const persistedEmpty = prepareScope(
      { scopeType: 'monitors', scopeMonitorIds: [], scopeGroup: '' },
      [{ id: 3 }],
    );
    expect(persistedEmpty.scope).toEqual({
      scopeType: 'monitors',
      scopeMonitorIds: [],
      scopeGroup: '',
    });
    expect(persistedEmpty.missingCount).toBe(0);
    expect(persistedEmpty.retainedCount).toBe(0);
    expect(persistedEmpty.persistedUnavailable).toBe(true);

    const groupScope = prepareScope(
      { scopeType: 'group', scopeMonitorIds: [1], scopeGroup: 'g1' },
      [],
    );
    expect(groupScope.scope).toEqual({
      scopeType: 'group',
      scopeMonitorIds: [1],
      scopeGroup: 'g1',
    });
    expect(groupScope.missingCount).toBe(0);
    expect(groupScope.retainedCount).toBe(0);
    expect(groupScope.persistedUnavailable).toBe(false);

    expect(existingMonitorIds([1, 2, 3, 2], [{ id: 2 }, { id: 4 }])).toEqual([2]);
  });
});

describe('事件与维护模型 · 编辑态范围准备（全部删除）', () => {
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
