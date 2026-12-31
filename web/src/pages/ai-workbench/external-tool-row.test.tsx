import { expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import type { ToolRow } from './use-run-stream';
import { initialLiveRun, reduceTimeline } from './use-timeline-reducer';
import { ToolCallList } from './run-card-parts';

function row(overrides: Partial<ToolRow> = {}): ToolRow {
  return {
    seq: 1,
    call: 1,
    tool: 'ext_101_get_status',
    argSummary: '',
    ok: true,
    resultSummary: '',
    durationMs: 12,
    failure: null,
    source: 'external-mcp',
    shape: { shape: 'object', fields: ['ok', 'items'], items: 2 },
    ...overrides,
  };
}

it('SSE 归约：started 写 source 且外部 args 对象不进入 argSummary；finished 写 source/shape', () => {
  const base = initialLiveRun(1);
  base.replaying = false;
  const { state } = reduceTimeline(base, {
    type: 'frames',
    runId: 1,
    frames: [
      {
        seq: 1,
        at: 1_700_000_000_000,
        type: 'tool.call.started',
        data: {
          call: 1,
          tool: 'ext_101_get_status',
          args: { keys: ['id'], argumentCount: 1, argumentBytes: 6 },
          source: 'external-mcp',
        },
      },
      {
        seq: 2,
        at: 1_700_000_000_100,
        type: 'tool.call.finished',
        data: {
          call: 1,
          tool: 'ext_101_get_status',
          ok: true,
          failure: null,
          summary: { shape: 'object', fields: ['ok'] },
          hint: null,
          durationMs: 12,
          source: 'external-mcp',
        },
      },
    ],
  });
  expect(state.toolRows).toHaveLength(1);
  const live = state.toolRows[0];
  expect(live.source).toBe('external-mcp');
  expect(live.shape).toEqual({ shape: 'object', fields: ['ok'] });
  expect(live.argSummary).toBe('');
  expect(live.resultSummary).toBe('');
});

it('SSE 归约：内置工具 source/shape 不变（空 source 不误判为外部）', () => {
  const base = initialLiveRun(1);
  base.replaying = false;
  const { state } = reduceTimeline(base, {
    type: 'frames',
    runId: 1,
    frames: [
      {
        seq: 1,
        at: 1_700_000_000_000,
        type: 'tool.call.started',
        data: { call: 1, tool: 'list_resources', args: { limit: 10 }, summary: 'limit=10' },
      },
      {
        seq: 2,
        at: 1_700_000_000_100,
        type: 'tool.call.finished',
        data: {
          call: 1,
          tool: 'list_resources',
          ok: true,
          failure: null,
          summary: { shape: 'object', fields: ['items'] },
          hint: null,
          durationMs: 3,
          source: 'internal-data',
        },
      },
    ],
  });
  const live = state.toolRows[0];
  expect(live.source).toBe('internal-data');
  expect(live.argSummary).toBe('limit=10');
  expect(live.shape).toEqual({ shape: 'object', fields: ['items'] });
});

it('外部成功行：徽标+映射名+安全摘要，不渲染 argSummary/参数键/正文/危险键', () => {
  renderWithProviders(
    <ToolCallList
      rows={[
        row({
          argSummary: 'secret-arg-should-hide',
          shape: {
            shape: 'object',
            fields: [
              'ok',
              'https://leak.example.test/x',
              '198.51.100.1',
              '__proto__',
              'sk-fixture-key',
              'title',
            ],
            items: 2,
          },
        }),
      ]}
      loading={false}
      failed={false}
      onRetry={() => {}}
    />,
  );
  const item = screen.getByRole('listitem');
  expect(within(item).getByTestId('tool-call-external-badge').textContent).toBe('外部 MCP');
  expect(item.textContent).toContain('ext_101_get_status');
  expect(item.textContent).toContain('成功');
  expect(item.textContent).toContain('12ms');
  const result = within(item).getByTestId('tool-call-result');
  expect(result.textContent).toBe('对象 · 键 ok、title 等 6 键 · 列表 2 项');
  expect(result.getAttribute('title')).toBe(result.textContent);
  expect(item.textContent).not.toContain('secret-arg-should-hide');
  expect(item.textContent).not.toContain('leak.example.test');
  expect(item.textContent).not.toContain('198.51.100.1');
  expect(item.textContent).not.toContain('sk-fixture-key');
  expect(item.textContent).not.toContain('__proto__');
});

it('外部新失败码固定文案优先（hint 为空仍显示）；既有失败码透传 hint；无 shape 留空', () => {
  renderWithProviders(
    <ToolCallList
      rows={[
        row({
          call: 1,
          ok: false,
          failure: 'external_unavailable',
          resultSummary: '',
          shape: null,
          seq: 1,
        }),
        row({
          call: 2,
          ok: false,
          failure: 'external_not_readonly',
          resultSummary: '',
          shape: null,
          seq: 2,
        }),
        row({
          call: 3,
          ok: false,
          failure: 'rate_limited',
          resultSummary: '',
          shape: null,
          seq: 3,
        }),
        row({
          call: 4,
          ok: false,
          failure: 'not_in_policy',
          resultSummary: '工具不在当前角色可用范围内',
          shape: null,
          seq: 4,
        }),
        row({ call: 5, ok: true, failure: null, shape: null, seq: 5 }),
      ]}
      loading={false}
      failed={false}
      onRetry={() => {}}
    />,
  );
  const rows = screen.getAllByRole('listitem');
  expect(within(rows[0]).getByTestId('tool-call-result').textContent).toBe(
    '外部 MCP 工具当前不可用',
  );
  expect(within(rows[1]).getByTestId('tool-call-result').textContent).toBe(
    '该外部 MCP 工具未声明为只读，不能调用',
  );
  expect(within(rows[2]).getByTestId('tool-call-result').textContent).toBe(
    '外部 MCP 工具调用过于频繁，请稍后再试',
  );
  expect(within(rows[3]).getByTestId('tool-call-result').textContent).toBe(
    '工具不在当前角色可用范围内',
  );
  expect(within(rows[4]).getByTestId('tool-call-result').textContent).toBe('');
  expect(within(rows[0]).getByTestId('tool-call-result').className).toContain('text-danger');
});

it('过渡期 source 缺失时用 ^ext_ 前缀兜底；内置行无徽标且沿用既有摘要', () => {
  renderWithProviders(
    <ToolCallList
      rows={[
        row({ source: '', tool: 'ext_101_get_status', shape: { shape: 'string' }, seq: 1 }),
        row({
          source: 'internal-data',
          tool: 'list_resources',
          argSummary: 'limit=10',
          resultSummary: '共 3 条',
          shape: null,
          seq: 2,
        }),
      ]}
      loading={false}
      failed={false}
      onRetry={() => {}}
    />,
  );
  const rows = screen.getAllByRole('listitem');
  expect(within(rows[0]).getByTestId('tool-call-external-badge')).toBeTruthy();
  expect(within(rows[0]).getByTestId('tool-call-result').textContent).toBe('文本');
  expect(within(rows[1]).queryByTestId('tool-call-external-badge')).toBeNull();
  expect(rows[1].textContent).toContain('limit=10');
  expect(rows[1].textContent).toContain('共 3 条');
  expect(within(rows[1]).getByTestId('tool-call-result').textContent).toBe('共 3 条');
});
