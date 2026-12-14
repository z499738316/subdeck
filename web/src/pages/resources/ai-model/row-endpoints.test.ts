import { describe, expect, it } from 'vitest';
import type { AiEndpoint } from '@/lib/ai-endpoints';
import { inheritedEndpointLabel, rowEndpointIssues, rowEndpointSummary } from './row-endpoints';

function endpoint(partial: Partial<AiEndpoint>): AiEndpoint {
  return { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST', ...partial };
}

describe('rowEndpointIssues · 数量规则', () => {
  it('空数组合法（自动默认）；非对话最多 1 条；chat 最多 16 条', () => {
    expect(rowEndpointIssues([], 'chat')).toEqual([]);
    expect(rowEndpointIssues([], 'embedding')).toEqual([]);
    expect(
      rowEndpointIssues(
        [endpoint({}), endpoint({ name: 'Two', type: 'anthropic', path: '/v1/messages' })],
        'embedding',
      ),
    ).toContainEqual({ message: '非对话模型只能有 1 条端点' });
    const many = Array.from({ length: 17 }, (_, index) =>
      endpoint({ name: `e-${index}`, type: 'openai', path: `/v1/chat/${index}` }),
    );
    expect(rowEndpointIssues(many, 'chat')).toContainEqual({ message: '对话模型最多 16 条端点' });
    expect(rowEndpointIssues(many, 'chat', { countLimit: false })).not.toContainEqual({
      message: '对话模型最多 16 条端点',
    });
  });
});

describe('rowEndpointIssues · name/type 唯一与兼容', () => {
  it('name 重复（trim、区分大小写）定位 name 字段', () => {
    expect(
      rowEndpointIssues(
        [
          endpoint({ name: '主', path: '/v1/a' }),
          endpoint({ name: ' 主 ', type: 'anthropic', path: '/v1/messages' }),
        ],
        'chat',
      ),
    ).toContainEqual({ endpointIndex: 1, field: 'name', message: '名称重复：主' });
    expect(
      rowEndpointIssues(
        [endpoint({ name: 'Main', path: '/v1/a' }), endpoint({ name: 'main', path: '/v1/b' })],
        'chat',
      ).filter((issue) => issue.field === 'name'),
    ).toEqual([]);
  });

  it('type 重复不区分大小写；不兼容定位 type；无法判断协议定位 path', () => {
    expect(
      rowEndpointIssues(
        [
          endpoint({ name: 'A', path: '/v1/a' }),
          endpoint({ name: 'B', type: 'OpenAI', path: '/v1/b' }),
        ],
        'chat',
      ),
    ).toContainEqual({
      endpointIndex: 1,
      field: 'type',
      message: '端点类型「OpenAI」在该模型内重复（与端点 1）',
    });
    expect(
      rowEndpointIssues(
        [endpoint({ name: 'E', type: 'embeddings', path: '/v1/embeddings' })],
        'chat',
      ),
    ).toContainEqual({ endpointIndex: 0, field: 'type', message: '端点类型与模型类型不兼容' });
    expect(
      rowEndpointIssues([endpoint({ name: 'x', type: 'custom', path: '/custom' })], 'chat'),
    ).toContainEqual({
      endpointIndex: 0,
      field: 'path',
      message: '无法从类型或路径判断协议，请使用标准端点路径或内置类型',
    });
  });

  it('跨行同名/同类型允许（只校验行内）', () => {
    const list = [endpoint({ name: 'Chat', type: 'openai', path: '/v1/a' })];
    expect(rowEndpointIssues(list, 'chat')).toEqual([]);
  });
});

describe('rowEndpointSummary · 含 name', () => {
  it('单条显示 `名称 · 路径`，GET 追加后缀', () => {
    expect(
      rowEndpointSummary([endpoint({ name: '主端点', path: '/v1/chat', method: 'GET' })]),
    ).toMatchObject({
      count: 1,
      empty: false,
      text: '主端点 · /v1/chat · GET',
      title: '主端点 · GET /v1/chat',
    });
  });

  it('多条显示 `N 条端点 · 名称… +N`；空显示未配置端点', () => {
    const summary = rowEndpointSummary([
      endpoint({ name: 'A', path: '/v1/a' }),
      endpoint({ name: 'B', path: '/v1/b' }),
      endpoint({ name: 'C', path: '/v1/c' }),
      endpoint({ name: 'D', path: '/v1/d' }),
    ]);
    expect(summary.lead).toBe('4 条端点 · ');
    expect(summary.text).toBe('4 条端点 · A、B、C +1');
    expect(summary.more).toBe(1);
    expect(rowEndpointSummary([])).toMatchObject({ empty: true, text: '未配置端点', count: 0 });
  });

  it('未配置端点展示自动默认（不报错）', () => {
    expect(inheritedEndpointLabel([endpoint({ name: 'Chat', path: '/v1/chat/completions' })])).toBe(
      '未配置（自动：Chat /v1/chat/completions）',
    );
    expect(inheritedEndpointLabel([])).toBe('未配置（自动）');
  });
});
