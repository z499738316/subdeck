import { describe, expect, it } from 'vitest';
import {
  checkCategory,
  checkDescriptionWithDiff,
  checkStatusLabel,
  hasCheckFeedback,
  normalizeCheckOutcome,
  type CheckOutcome,
} from '@/components/mcp/check-model';
import { normalizeAggregationCheckOutcomes } from '@/pages/mcp/aggregations/aggregation-model';
import type { AggregationMember } from '@/pages/mcp/aggregations/aggregation-model';
import type { McpCheckResponse } from '@/components/mcp/types';

function response(partial: Partial<McpCheckResponse> & { status?: string }): McpCheckResponse {
  return {
    result: {
      status: partial.status ?? 'bad',
      toolCount: 0,
      ...partial.result,
    },
    ...partial,
  } as McpCheckResponse;
}

describe('check outcome normalization', () => {
  it('keeps diff only for a fully successful check', () => {
    const warn = normalizeCheckOutcome(
      response({
        status: 'warn',
        result: { status: 'warn', toolCount: 5 },
        diff: { added: ['a'], removed: ['b'], toolCount: 5 },
      }),
      { key: 'resource:1', name: '资源' },
    );
    expect(warn.diff).toBeUndefined();
    expect(hasCheckFeedback(warn)).toBe(true);

    const bad = normalizeCheckOutcome(
      response({
        status: 'bad',
        diff: { added: ['a'], removed: [], toolCount: 0 },
      }),
      { key: 'resource:1', name: '资源' },
    );
    expect(bad.diff).toBeUndefined();

    const on = normalizeCheckOutcome(
      response({
        status: 'on',
        result: { status: 'on', toolCount: 2 },
        diff: { added: ['a'], removed: ['old'], toolCount: 2 },
      }),
      { key: 'resource:1', name: '资源' },
    );
    expect(on.diff).toEqual({ added: ['a'], removed: ['old'], toolCount: 2 });
    expect(hasCheckFeedback(on)).toBe(true);
  });

  it('reads diff from result as well as the top level', () => {
    const outcome = normalizeCheckOutcome(
      {
        result: {
          status: 'on',
          toolCount: 1,
          diff: { added: ['x'], removed: [] },
        },
      },
      { key: 'resource:2', name: '资源' },
    );
    expect(outcome.diff?.added).toEqual(['x']);
  });
});

describe('check recovery and clean feedback', () => {
  it('marks recovery only when the previous status was a failure or warning', () => {
    for (const previousStatus of ['bad', 'warn']) {
      expect(
        normalizeCheckOutcome(response({ status: 'on' }), {
          key: 'resource:1',
          name: '资源',
          previousStatus,
        }).recovered,
        `${previousStatus} → on 应显示恢复`,
      ).toBe(true);
    }
    for (const previousStatus of ['on', 'unknown', '']) {
      expect(
        normalizeCheckOutcome(response({ status: 'on' }), {
          key: 'resource:1',
          name: '资源',
          previousStatus,
        }).recovered,
        `${previousStatus || '空'} → on 不应显示恢复`,
      ).toBe(false);
    }
    expect(
      normalizeCheckOutcome(response({ status: 'on' }), {
        key: 'resource:1',
        name: '资源',
      }).recovered,
    ).toBe(false);
  });

  it('does not report feedback for a clean pass', () => {
    const outcome: CheckOutcome = {
      key: 'resource:1',
      name: '资源',
      status: 'on',
      toolCount: 3,
    };
    expect(hasCheckFeedback(outcome)).toBe(false);
    expect(checkDescriptionWithDiff(outcome, '3 个工具')).toBe('3 个工具');
    expect(
      checkDescriptionWithDiff({ ...outcome, diff: { added: ['a'], removed: ['b'] } }, '3 个工具'),
    ).toBe('3 个工具 · 新增 1 · 删除 1');
  });
});

describe('check categories and labels', () => {
  it('maps known error codes to fixed Chinese categories', () => {
    expect(checkCategory('upstream_timeout')).toBe('超时');
    expect(checkCategory('upstream_unavailable')).toBe('连接失败');
    expect(checkCategory('upstream_protocol_error')).toBe('协议不兼容');
    expect(checkCategory('upstream_response_too_large')).toBe('响应过大');
    expect(checkCategory('auth')).toBe('鉴权失败');
    expect(checkCategory('tool_name_conflict')).toBe('工具名冲突');
    expect(checkCategory('something_new')).toBe('未知错误');
    expect(checkCategory('')).toBe('');
  });

  it('labels status and recovery', () => {
    expect(checkStatusLabel('bad')).toBe('检查失败');
    expect(checkStatusLabel('warn')).toBe('检查有警告');
    expect(checkStatusLabel('on')).toBe('检查通过');
    expect(checkStatusLabel('on', true)).toBe('检查已恢复');
  });
});

describe('aggregation check outcomes', () => {
  const members: AggregationMember[] = [
    {
      id: 7,
      aggregationId: 3,
      name: '成员 A',
      slug: 'member-a',
      transport: 'http',
      enabled: true,
      lastCheckStatus: 'bad',
    },
  ];

  it('normalizes each batch result with member names and previous status', () => {
    const outcomes = normalizeAggregationCheckOutcomes(
      {
        results: [
          {
            member: {
              serverId: 7,
              id: 7,
              aggregationId: 3,
              name: '成员 A',
              slug: 'member-a',
              transport: 'http',
              enabled: true,
            },
            result: { status: 'on', toolCount: 2 },
            diff: { added: ['x'], removed: [] },
          },
          {
            result: { status: 'bad', toolCount: 0, errorCode: 'auth' },
          },
        ],
      },
      members,
    );
    expect(outcomes).toHaveLength(2);
    expect(outcomes[0]).toMatchObject({
      key: 'aggregation:3:7',
      name: '成员 A',
      recovered: true,
      diff: { added: ['x'], removed: [] },
    });
    expect(outcomes[1]).toMatchObject({ name: '成员 2', status: 'bad', errorCode: 'auth' });
  });
});
