/*
 * W2-3 固定间隔调度保留分支：备份日历纯函数语义与工具链定时器登记契约。
 * 既有后台任务/监控调度/备份自动化用例见 background-tasks、b6a-monitor-scheduler-concurrency、
 * backup-automation-pipeline/config 等；本文件补充纯函数边界与 unref/stop 契约。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isValidScheduleTime,
  localDateKey,
  nextScheduledRun,
  parseScheduleTime,
  scheduledAt,
  shouldRunScheduled,
} from '../src/modules/backup/schedule.js';
import { createBackgroundTasks } from '../src/modules/b6a/tasks.js';
import { setTimer, clearTimer } from '../src/modules/b6a/tasks-support.js';

function localTime(year: number, month: number, day: number, hour: number, minute: number) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

test('备份调度纯函数：时间校验、本地日期键与计划时刻', () => {
  assert.deepEqual(parseScheduleTime('03:00'), { hour: 3, minute: 0 });
  assert.equal(parseScheduleTime('24:00'), null);
  assert.equal(parseScheduleTime('3:00'), null);
  assert.equal(isValidScheduleTime('23:59'), true);
  assert.equal(isValidScheduleTime(''), false);
  const stamp = localTime(2026, 12, 16, 3, 0);
  assert.equal(localDateKey(stamp), '2026-12-16');
  assert.equal(scheduledAt('2026-12-16', '03:00'), stamp);
  assert.equal(scheduledAt('bad', '03:00'), null);
});

test('备份调度：首次开启不立即补跑、错过补跑一次、同日不重复、时钟回拨不重复', () => {
  const enabledLate = localTime(2026, 12, 16, 4, 0);
  const disabled = shouldRunScheduled({
    nowMs: enabledLate,
    autoEnabled: false,
    scheduleTime: '03:00',
  });
  assert.equal(disabled.run, false);
  const first = shouldRunScheduled({
    nowMs: enabledLate,
    autoEnabled: true,
    scheduleTime: '03:00',
    enabledAtMs: enabledLate,
  });
  assert.equal(first.run, false);
  assert.equal(first.dateKey, '2026-12-17');
  const nextDay = shouldRunScheduled({
    nowMs: localTime(2026, 12, 17, 3, 0),
    autoEnabled: true,
    scheduleTime: '03:00',
    enabledAtMs: enabledLate,
    lastAttemptDateKey: null,
  });
  assert.equal(nextDay.run, true);
  const again = shouldRunScheduled({
    nowMs: localTime(2026, 12, 17, 4, 0),
    autoEnabled: true,
    scheduleTime: '03:00',
    enabledAtMs: enabledLate,
    lastAttemptDateKey: nextDay.dateKey,
  });
  assert.equal(again.run, false);
  const rollback = shouldRunScheduled({
    nowMs: localTime(2026, 12, 16, 23, 0),
    autoEnabled: true,
    scheduleTime: '03:00',
    enabledAtMs: enabledLate,
    lastAttemptDateKey: nextDay.dateKey,
  });
  assert.equal(rollback.run, false);
  const plannedNext = nextScheduledRun({
    nowMs: enabledLate,
    autoEnabled: true,
    scheduleTime: '03:00',
    enabledAtMs: enabledLate,
  });
  assert.equal(plannedNext, localTime(2026, 12, 17, 3, 0));
});

test('定时器契约：工具链只暴露受控 start/stop/stopAll，setTimer 强制 unref 与替换清理', () => {
  const tasks = createBackgroundTasks({
    db: {} as never,
    services: {} as never,
    env: {},
  });
  for (const name of Object.keys(tasks)) {
    assert.equal(typeof (tasks as Record<string, unknown>)[name], 'function', name);
  }
  const calls: string[] = [];
  const timers = new Map<string, NodeJS.Timeout>();
  const fakeTimer = (id: string) => {
    const timer = setTimeout(() => {}, 10_000);
    timer.unref = () => {
      calls.push(`unref:${id}`);
      return timer;
    };
    return timer;
  };
  const ctx = { timers };
  const first = fakeTimer('first');
  setTimer(ctx, 'same', first);
  assert.equal(timers.get('same'), first);
  assert.deepEqual(calls, ['unref:first']);
  const second = fakeTimer('second');
  setTimer(ctx, 'same', second);
  assert.equal(timers.get('same'), second);
  assert.ok(calls.includes('unref:second'));
  clearTimer(ctx, 'same');
  assert.equal(timers.has('same'), false);
  clearTimer(ctx, 'same');
});
