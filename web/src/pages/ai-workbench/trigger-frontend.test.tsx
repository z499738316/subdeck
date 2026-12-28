/**
 * 触发器前端组件测试（批次 3，AC-01/02 前端面 + 模型纯函数）：
 * - workbench-model 纯函数（formatRunTime 四档 / deliverySummaryText 四态 / nextFireText 三态 /
 *   targetRoute trigger 映射与数字校验）；
 * - use-workbench-url 参数解析（trigger/proposal 非法剔除）；
 * - use-composer-draft 前缀族（同前缀不重复 / 换前缀替换 / 追加）与引用白名单 trigger。
 */
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useWorkbenchUrlProbe } from './use-workbench-url.test-helper';
import { applyPrefill, useComposerDraft } from './use-composer-draft';
import { deliverySummaryText, formatRunTime, nextFireText, targetRoute } from './workbench-model';

const NOW = new Date('2026-12-28T10:00:00').getTime();
const at = (iso: string): number => new Date(iso).getTime();

describe('formatRunTime 四档', () => {
  it('今天 / 昨天 / 今年内 / 跨年', () => {
    expect(formatRunTime(at('2026-12-28T08:30:00'), NOW)).toBe('今天 08:30');
    expect(formatRunTime(at('2026-12-27T08:30:00'), NOW)).toBe('昨天 08:30');
    expect(formatRunTime(at('2026-12-21T08:30:00'), NOW)).toBe('12/21 08:30');
    expect(formatRunTime(at('2025-12-21T08:30:00'), NOW)).toBe('2025/12/21 08:30');
    expect(formatRunTime(null, NOW)).toBe('—');
  });
});

describe('deliverySummaryText 四态', () => {
  it('未投递 / 推送 / 失败 / 跳过', () => {
    expect(deliverySummaryText(null)).toBe('未投递');
    expect(deliverySummaryText({ total: 0, failed: 0, skipped: 0 })).toBe('未投递');
    expect(deliverySummaryText({ total: 2, failed: 0, skipped: 0 })).toBe('推送至 2 个渠道');
    expect(deliverySummaryText({ total: 2, failed: 1, skipped: 0 })).toBe(
      '推送至 2 个渠道 · 1 个失败',
    );
    expect(deliverySummaryText({ total: 2, failed: 1, skipped: 1 })).toBe(
      '推送至 2 个渠道 · 1 个失败 · 1 个跳过',
    );
  });
});

describe('nextFireText 三态', () => {
  it('定时 / 事件 / 总开关关闭', () => {
    expect(nextFireText({ type: 'cron', scheduleDescription: '每天 08:30' }, true)).toBe(
      '每天 08:30',
    );
    expect(nextFireText({ type: 'event', eventKey: 'service_down' }, true)).toBe(
      '等待事件「service_down」',
    );
    expect(nextFireText({ type: 'cron', scheduleDescription: '每天 08:30' }, false)).toBe(
      '自动运行未开启',
    );
    expect(nextFireText(null, true)).toBe('');
  });
});

describe('targetRoute trigger 映射（§14.3）', () => {
  it('数字主键 → 深链；非法 → 回退 /ai；映射外 → null', () => {
    expect(targetRoute('trigger', '7')).toBe('#/ai?trigger=7');
    expect(targetRoute('trigger', 'abc')).toBe('#/ai');
    expect(targetRoute('proposal', '7')).toBeNull();
  });
});

describe('深链参数解析（T-F-04 矩阵子集）', () => {
  it('trigger / proposal 非法值剔除、正整数保留', () => {
    const harness = renderHook(() => useWorkbenchUrlProbe(), {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={['/ai?trigger=3&proposal=1e3&run=0&conversation=12']}>
          {children as React.ReactNode}
        </MemoryRouter>
      ),
    });
    const state = harness.result.current;
    expect(state.triggerId).toBe(3);
    expect(state.proposalId).toBeNull(); // 1e3 非法
    expect(state.runId).toBeNull(); // 0 非法
    expect(state.conversationId).toBe(12);
  });
});

describe('applyPrefill 前缀族（02-ui §4.8）', () => {
  it('同前缀不重复', () => {
    expect(applyPrefill('停用触发器「x」：正文', '停用触发器「x」：')).toBe(
      '停用触发器「x」：正文',
    );
  });
  it('换前缀替换（提案前缀 → 触发器前缀）', () => {
    expect(applyPrefill('修改提案 PB-000001：旧文', '启用触发器「y」：')).toBe(
      '启用触发器「y」：旧文',
    );
  });
  it('触发器前缀互相替换', () => {
    expect(applyPrefill('停用触发器「x」：', '修改触发器「x」：')).toBe('修改触发器「x」：');
  });
  it('其他内容前置追加', () => {
    expect(applyPrefill('普通输入', '新建触发器：')).toBe('新建触发器：普通输入');
  });
});

describe('useComposerDraft 引用白名单', () => {
  it('trigger 引用被接受', () => {
    const harness = renderHook(() => useComposerDraft(null));
    act(() => {
      harness.result.current.prefill({
        prefix: '停用触发器「z」：',
        reference: { type: 'trigger', id: '9', label: '触发器「z」' },
      });
    });
    expect(harness.result.current.reference?.type).toBe('trigger');
    expect(harness.result.current.reference?.id).toBe('9');
  });
});
