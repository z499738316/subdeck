/**
 * 触发器前端组件测试（批次 3，AC-01/02 前端面 + 模型纯函数）：
 * - workbench-model 纯函数（formatRunTime 四档 / deliverySummaryText 四态 / nextFireText 三态 /
 *   targetRoute trigger 映射与数字校验）；
 * - use-workbench-url 参数解析（trigger/proposal 非法剔除）；
 * - use-composer-draft 前缀族（同前缀不重复 / 换前缀替换 / 追加）与引用白名单 trigger。
 */
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useWorkbenchUrlProbe, useWorkbenchUrlSearchProbe } from './use-workbench-url.test-helper';
import { applyPrefill, useComposerDraft } from './use-composer-draft';
import { useTriggerPrefillBridge } from './use-trigger-views';
import {
  deliverySummaryText,
  formatRunTime,
  nextFireText,
  resultTarget,
  targetRoute,
} from './workbench-model';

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

describe('targetRoute output 映射与原型键防御（Phase 3 批 3）', () => {
  it('output 数字主键 → 深链；null / abc 回退 /ai', () => {
    expect(targetRoute('output', '7')).toBe('#/ai?output=7');
    expect(targetRoute('output', null)).toBe('#/ai');
    expect(targetRoute('output', 'abc')).toBe('#/ai');
  });

  it('原型键与未知类型返回 null 且不抛错；既有映射不变', () => {
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(() => targetRoute(key, '7')).not.toThrow();
      expect(targetRoute(key, '7')).toBeNull();
    }
    expect(targetRoute('proposal', '7')).toBeNull();
    expect(targetRoute('unknown', '1')).toBeNull();
    expect(targetRoute('resource', '5')).toBe('#/r/5');
    expect(targetRoute('resource', 'abc')).toBe('#/rules');
    expect(targetRoute('aggregate', '1')).toBe('#/aggregates');
    expect(targetRoute('subscription', '6')).toBe('#/subscriptions/6');
    expect(targetRoute('monitor', '1')).toBe('#/monitor');
    expect(targetRoute('trigger', '7')).toBe('#/ai?trigger=7');
    expect(targetRoute('trigger', null)).toBe('#/ai');
  });
});

function renderUrlProbe(initialEntry: string) {
  return renderHook(() => useWorkbenchUrlProbe(), {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={[initialEntry]}>{children as React.ReactNode}</MemoryRouter>
    ),
  });
}

describe('深链 output 参数解析（Phase 3 批 3）', () => {
  it.each([
    ['?output=7', 7],
    ['?output=abc', null],
    ['?output=0', null],
    ['?output=1e3', null],
    ['?output=007', null],
    ['?output=0000000000007', null],
    ['?output=1234567890123', null],
  ])('%s → %s', (query, expected) => {
    const harness = renderUrlProbe(`/ai${query}`);
    expect(harness.result.current.outputId).toBe(expected);
  });

  it('output 与 trigger 同时解析；开/清 output 不影响 trigger', async () => {
    const harness = renderUrlProbe('/ai?output=7&trigger=3');
    expect(harness.result.current.outputId).toBe(7);
    expect(harness.result.current.triggerId).toBe(3);
    act(() => harness.result.current.openOutput(null));
    await waitFor(() => expect(harness.result.current.outputId).toBeNull());
    expect(harness.result.current.triggerId).toBe(3);
    act(() => harness.result.current.openOutput(9));
    await waitFor(() => expect(harness.result.current.outputId).toBe(9));
    expect(harness.result.current.triggerId).toBe(3);
  });
});

describe('applyPrefill 产出前缀族四条（Phase 3 批 3）', () => {
  const prefixes = ['新建产出：', '停用产出「x」：', '启用产出「x」：', '修改产出「x」：'];

  it('同前缀不重复', () => {
    for (const prefix of prefixes) {
      expect(applyPrefill(`${prefix}正文`, prefix)).toBe(`${prefix}正文`);
    }
  });

  it('与触发器前缀互相替换', () => {
    expect(applyPrefill('新建触发器：说明', '新建产出：')).toBe('新建产出：说明');
    expect(applyPrefill('新建产出：说明', '新建触发器：')).toBe('新建触发器：说明');
    expect(applyPrefill('停用触发器「x」：旧', '停用产出「x」：')).toBe('停用产出「x」：旧');
    expect(applyPrefill('修改产出「x」：旧', '启用触发器「x」：')).toBe('启用触发器「x」：旧');
  });

  it('与提案前缀替换、产出前缀互相替换、其他内容前置追加', () => {
    expect(applyPrefill('修改提案 PB-000001：旧文', '修改产出「x」：')).toBe('修改产出「x」：旧文');
    expect(applyPrefill('重新生成提案 PB-000002：旧文', '启用产出「x」：')).toBe(
      '启用产出「x」：旧文',
    );
    expect(applyPrefill('停用产出「x」：旧', '启用产出「x」：')).toBe('启用产出「x」：旧');
    expect(applyPrefill('修改产出「旧」：旧', '修改产出「新」：')).toBe('修改产出「新」：旧');
    for (const prefix of prefixes) {
      expect(applyPrefill('普通输入', prefix)).toBe(`${prefix}普通输入`);
    }
  });
});

describe('useComposerDraft output 引用', () => {
  it('output 引用被接受并保留 label', () => {
    const harness = renderHook(() => useComposerDraft(null));
    act(() => {
      harness.result.current.prefill({
        prefix: '修改产出「z」：',
        reference: { type: 'output', id: '9', label: '产出「z」' },
      });
    });
    expect(harness.result.current.reference).toEqual({
      type: 'output',
      id: '9',
      label: '产出「z」',
    });
  });
});

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setupBridge() {
  const order: string[] = [];
  const composer = {
    prefill: vi.fn((_request: unknown) => {
      order.push('prefill');
    }),
  };
  const textarea = document.createElement('textarea');
  textarea.value = '已有文字';
  document.body.appendChild(textarea);
  const focusSpy = vi.spyOn(textarea, 'focus').mockImplementation(() => {
    order.push('focus');
  });
  const inputRef = { current: textarea } as React.RefObject<HTMLTextAreaElement | null>;
  const closeAll = vi.fn(() => {
    order.push('closeAll');
  });
  const announce = vi.fn((text: string) => {
    order.push(`announce:${text}`);
  });
  const rafSpy = vi
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
  const rendered = renderHook(() =>
    useTriggerPrefillBridge(composer, inputRef, closeAll, announce),
  );
  cleanups.push(() => {
    rendered.unmount();
    textarea.remove();
    rafSpy.mockRestore();
  });
  return { order, composer, closeAll, announce, focusSpy };
}

describe('预填桥：先关抽屉再预填（S1，Phase 3 批 3）', () => {
  it('合法事件：closeAll 在 prefill 之前、prefill 参数正确、announce 与 focus 被调用', () => {
    const { order, composer, closeAll, announce, focusSpy } = setupBridge();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('subdeck:workbench-prefill', {
          detail: {
            prefix: '停用产出「z」：',
            reference: { type: 'output', id: '7', label: '产出「z」' },
            announce: '停用产出「z」：发送后生成提案',
          },
        }),
      );
    });
    expect(closeAll).toHaveBeenCalledTimes(1);
    expect(composer.prefill).toHaveBeenCalledTimes(1);
    expect(composer.prefill).toHaveBeenCalledWith({
      prefix: '停用产出「z」：',
      reference: { type: 'output', id: '7', label: '产出「z」' },
    });
    expect(order.indexOf('closeAll')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('closeAll')).toBeLessThan(order.indexOf('prefill'));
    expect(order.indexOf('prefill')).toBeLessThan(order.indexOf('focus'));
    expect(announce).toHaveBeenCalledWith('停用产出「z」：发送后生成提案');
    expect(focusSpy).toHaveBeenCalled();
  });

  it('非法 reference.id 或超长 prefix 被丢弃，closeAll 不调用', () => {
    const { composer, closeAll, announce, focusSpy } = setupBridge();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('subdeck:workbench-prefill', {
          detail: {
            prefix: '停用产出「z」：',
            reference: { type: 'output', id: 'abc', label: '产出「z」' },
            announce: '不应播报',
          },
        }),
      );
      window.dispatchEvent(
        new CustomEvent('subdeck:workbench-prefill', {
          detail: {
            prefix: `新建产出：${'x'.repeat(2000)}`,
            reference: null,
            announce: '不应播报',
          },
        }),
      );
    });
    expect(closeAll).not.toHaveBeenCalled();
    expect(composer.prefill).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(focusSpy).not.toHaveBeenCalled();
  });
});

describe('m7 前导零五键统一拒绝（Phase 4 遗留清尾）', () => {
  it.each([
    ['?output=007', 'outputId'],
    ['?trigger=01', 'triggerId'],
    ['?run=00', 'runId'],
    ['?proposal=0', 'proposalId'],
    ['?conversation=01', 'conversationId'],
    ['?conversation=1e3', 'conversationId'],
  ])('%s 静默剔除（%s 为 null）', (query, key) => {
    const harness = renderUrlProbe(`/ai${query}`);
    expect((harness.result.current as unknown as Record<string, unknown>)[key]).toBeNull();
  });

  it('组合参数：非法 output 剔除，合法 trigger 照常打开', () => {
    const harness = renderUrlProbe('/ai?output=007&trigger=5');
    expect(harness.result.current.outputId).toBeNull();
    expect(harness.result.current.triggerId).toBe(5);
  });

  it('合法值（无前导零 1–12 位）零回归', () => {
    const harness = renderUrlProbe('/ai?conversation=4&run=3&trigger=1&proposal=2&output=9');
    expect(harness.result.current).toMatchObject({
      conversationId: 4,
      runId: 3,
      triggerId: 1,
      proposalId: 2,
      outputId: 9,
    });
  });

  it('targetRoute 前导零回退：output / trigger → /ai；resource / subscription 回退列表', () => {
    expect(targetRoute('output', '007')).toBe('#/ai');
    expect(targetRoute('trigger', '01')).toBe('#/ai');
    expect(targetRoute('resource', '007')).toBe('#/rules');
    expect(targetRoute('subscription', '06')).toBe('#/subscriptions');
    expect(targetRoute('output', '123456789012')).toBe('#/ai?output=123456789012');
  });

  it('resultTarget：同页 trigger / output、空非法 id 回退 null、跨页路由、原型键不渲染', () => {
    expect(resultTarget('output', '5')).toEqual({ kind: 'same', key: 'output', id: 5 });
    expect(resultTarget('trigger', '12')).toEqual({ kind: 'same', key: 'trigger', id: 12 });
    expect(resultTarget('output', '007')).toEqual({ kind: 'same', key: 'output', id: null });
    expect(resultTarget('output', null)).toEqual({ kind: 'same', key: 'output', id: null });
    expect(resultTarget('output', '5&x=1')).toEqual({ kind: 'same', key: 'output', id: null });
    expect(resultTarget('resource', '7')).toEqual({ kind: 'route', route: '#/r/7' });
    expect(resultTarget('aggregate', '1')).toEqual({ kind: 'route', route: '#/aggregates' });
    expect(resultTarget('monitor', '1')).toEqual({ kind: 'route', route: '#/monitor' });
    for (const key of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(() => resultTarget(key, '7')).not.toThrow();
      expect(resultTarget(key, '7')).toBeNull();
    }
    expect(resultTarget('unknown', '1')).toBeNull();
    expect(resultTarget('proposal', '7')).toBeNull();
  });
});

describe('U5 openResult 同页 replace（S3 保留 conversation）', () => {
  function renderSearchProbe(initialEntry: string) {
    return renderHook(() => useWorkbenchUrlSearchProbe(), {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={[initialEntry]}>{children as React.ReactNode}</MemoryRouter>
      ),
    });
  }

  it('output：清 run/proposal/trigger，保留 conversation，只写 output（replace）', async () => {
    const harness = renderSearchProbe('/ai?conversation=4&run=3&trigger=1&proposal=2');
    act(() => harness.result.current.openResult('output', 9));
    await waitFor(() => expect(harness.result.current.outputId).toBe(9));
    const search = harness.result.current.search;
    expect(search).toContain('conversation=4');
    expect(search).toContain('output=9');
    expect(search).not.toContain('run=');
    expect(search).not.toContain('trigger=');
    expect(search).not.toContain('proposal=');
    expect(harness.result.current.conversationId).toBe(4);
    expect(harness.result.current.runId).toBeNull();
    expect(harness.result.current.triggerId).toBeNull();
    expect(harness.result.current.proposalId).toBeNull();
  });

  it('trigger：清 run/proposal/output，保留 conversation，只写 trigger', async () => {
    const harness = renderSearchProbe('/ai?conversation=4&run=3&output=9&proposal=2');
    act(() => harness.result.current.openResult('trigger', 5));
    await waitFor(() => expect(harness.result.current.triggerId).toBe(5));
    const search = harness.result.current.search;
    expect(search).toContain('conversation=4');
    expect(search).toContain('trigger=5');
    expect(search).not.toContain('output=');
    expect(search).not.toContain('run=');
    expect(search).not.toContain('proposal=');
  });

  it('无 conversation 时不额外添加；id 为 null 时清目标键', async () => {
    const harness = renderSearchProbe('/ai?run=3&output=9');
    act(() => harness.result.current.openResult('output', null));
    await waitFor(() => expect(harness.result.current.search).toBe(''));
    expect(harness.result.current.search).not.toContain('conversation');
  });
});
