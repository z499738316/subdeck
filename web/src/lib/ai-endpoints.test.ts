import { describe, expect, it } from 'vitest';
import type { AiEndpoint } from './ai-endpoint-catalog';
import {
  parseEndpointJsonLine,
  serializeEndpointJsonLine,
  AI_CHAT_ENDPOINT_TYPES,
  AI_ENDPOINT_INFO,
  AI_ENDPOINT_MAX,
  AI_ENDPOINT_SHORT,
  AI_MODEL_TYPE_ENDPOINT,
  aiEndpointInfo,
  chatProtocolOfEndpoints,
  compatibleEndpointsForType,
  defaultEndpointValuesForType,
  endpointCompatibleWithType,
  endpointPresetForType,
  endpointSemanticOf,
  endpointTypeLabel,
  endpointTypeShort,
  fallbackEndpointsForType,
  nextEndpointName,
  normalizeEndpointValue,
  normalizeEndpointValues,
  parseEndpointsJson,
  serializeEndpointsJson,
} from './ai-endpoints';

describe('AI 端点目录', () => {
  it('11 个内置端点，短名/默认路径/方法齐全', () => {
    expect(Object.keys(AI_ENDPOINT_INFO)).toHaveLength(11);
    expect(AI_ENDPOINT_MAX).toBe(16);
    expect(AI_CHAT_ENDPOINT_TYPES).toEqual([
      'openai',
      'openai-response',
      'openai-response-compact',
      'anthropic',
    ]);
    expect(AI_ENDPOINT_SHORT.openai).toBe('Chat');
    expect(AI_ENDPOINT_SHORT.anthropic).toBe('Anthropic');
    expect(endpointTypeShort('custom-type')).toBe('custom-type');
    expect(endpointTypeLabel('embeddings')).toBe('OpenAI Embeddings');
  });

  it('语义：内置优先、路径后缀、类型名关键词、volc-tts 无法判断', () => {
    expect(endpointSemanticOf({ name: 'Chat', type: 'anthropic', path: '', method: 'POST' })).toBe(
      'anthropic',
    );
    expect(
      endpointSemanticOf({
        name: 'x',
        type: 'vendor-a',
        path: '/v1/responses/compact',
        method: 'POST',
      }),
    ).toBe('openai-response-compact');
    expect(
      endpointSemanticOf({ name: 'x', type: 'vendor-b', path: 'messages', method: 'POST' }),
    ).toBe('anthropic');
    expect(
      endpointSemanticOf({ name: 'x', type: 'claude-proxy', path: '/x', method: 'POST' }),
    ).toBe('anthropic');
    expect(endpointSemanticOf({ name: 'x', type: 'my-embed', path: '/x', method: 'POST' })).toBe(
      'embeddings',
    );
    expect(
      endpointSemanticOf({ name: 'x', type: 'volc-tts', path: '/v1/audio/speech', method: 'POST' }),
    ).toBe(null);
    expect(
      endpointSemanticOf({ name: 'x', type: 'unknown-type', path: '/custom', method: 'POST' }),
    ).toBeNull();
  });
});

describe('AI 端点默认值、兼容与归一', () => {
  it('默认端点带 name：chat 按协议，非对话唯一端点', () => {
    expect(defaultEndpointValuesForType('chat', 'openai')).toEqual([
      { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ]);
    expect(defaultEndpointValuesForType('chat', 'anthropic')).toEqual([
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ]);
    for (const type of ['embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation']) {
      const endpoints = defaultEndpointValuesForType(type);
      expect(endpoints).toHaveLength(1);
      expect(endpoints[0].type).toBe(AI_MODEL_TYPE_ENDPOINT[type]);
      expect(endpoints[0].name).toBe(AI_ENDPOINT_SHORT[AI_MODEL_TYPE_ENDPOINT[type]]);
    }
  });

  it('endpointPresetForType 返回完整预设；未知类型 name 回退 type', () => {
    expect(endpointPresetForType('embeddings')).toEqual({
      name: 'Embeddings',
      type: 'embeddings',
      path: '/v1/embeddings',
      method: 'POST',
    });
    expect(endpointPresetForType('vendor-x')).toEqual({
      name: 'vendor-x',
      type: 'vendor-x',
      path: '',
      method: 'POST',
    });
  });

  it('nextEndpointName 按短名递增，跳过已用名称', () => {
    expect(nextEndpointName('openai', [])).toBe('Chat');
    expect(
      nextEndpointName('openai', [{ name: 'Chat', type: 'openai', path: '/a', method: 'POST' }]),
    ).toBe('Chat-2');
    expect(
      nextEndpointName('openai', [
        { name: 'Chat', type: 'openai', path: '/a', method: 'POST' },
        { name: 'Chat-2', type: 'openai-response', path: '/b', method: 'POST' },
      ]),
    ).toBe('Chat-3');
  });
});

describe('AI 端点兼容与 chat 协议', () => {
  it('兼容过滤与回退：资源级兼容子集 → 类型默认', () => {
    const mirror: AiEndpoint[] = [
      { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { name: 'Embed', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
      { name: '自定义', type: 'my-custom', path: '/custom', method: 'POST' },
    ];
    expect(compatibleEndpointsForType(mirror, 'chat')).toEqual([mirror[0]]);
    expect(compatibleEndpointsForType(mirror, 'embedding')).toEqual([mirror[1]]);
    expect(fallbackEndpointsForType('embedding', mirror)).toEqual([mirror[1]]);
    expect(fallbackEndpointsForType('tts', mirror)).toEqual([
      { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
    ]);
    expect(
      endpointCompatibleWithType('chat', {
        name: 'x',
        type: 'vendor',
        path: '/v1/messages',
        method: 'POST',
      }),
    ).toBe(true);
    expect(
      endpointCompatibleWithType('embedding', {
        name: 'x',
        type: 'openai',
        path: '/x',
        method: 'POST',
      }),
    ).toBe(false);
  });

  it('chat 默认协议：首个对话协议 → fallback', () => {
    expect(
      chatProtocolOfEndpoints([
        { name: 'Responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
        { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
      ]),
    ).toBe('openai');
    expect(
      chatProtocolOfEndpoints(
        [{ name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
        'openai',
      ),
    ).toBe('openai');
    expect(chatProtocolOfEndpoints([], 'anthropic')).toBe('anthropic');
    expect(aiEndpointInfo('missing')).toBeNull();
  });
});

describe('AI 端点值归一', () => {
  it('单条端点归一：name 缺失补齐、trim、method 大写、重复类型去重', () => {
    expect(
      normalizeEndpointValue({
        name: ' 主端点 ',
        type: ' openai ',
        path: ' /v1/x ',
        method: 'get',
      }),
    ).toEqual({ name: '主端点', type: 'openai', path: '/v1/x', method: 'GET' });
    expect(normalizeEndpointValue({ type: 'openai', path: '/v1/x' })).toEqual({
      name: 'Chat',
      type: 'openai',
      path: '/v1/x',
      method: 'POST',
    });
    expect(normalizeEndpointValue({ name: 'x', type: '', path: '/v1/x' })).toBeNull();
    expect(normalizeEndpointValue({ name: 'x', type: 'openai' })).toBeNull();
    expect(normalizeEndpointValue('openai')).toBeNull();
    expect(
      normalizeEndpointValues([
        { name: 'A', type: 'openai', path: '/v1/a', method: 'POST' },
        { name: 'B', type: 'OpenAI', path: '/v1/b', method: 'POST' },
        { name: 'C', type: 'anthropic', path: '/v1/messages', method: 'GET' },
      ]),
    ).toEqual([
      { name: 'A', type: 'openai', path: '/v1/a', method: 'POST' },
      { name: 'C', type: 'anthropic', path: '/v1/messages', method: 'GET' },
    ]);
  });
});

describe('端点 JSON 双表示', () => {
  it('合法数组解析并补齐 name；method 只做字符串归一', () => {
    const text = JSON.stringify([
      { type: 'anthropic', path: '/v1/messages' },
      { name: '备用', type: 'openai', path: '/v1/chat/completions', method: 'get' },
    ]);
    expect(parseEndpointsJson(text)).toEqual({
      ok: true,
      endpoints: [
        { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
        { name: '备用', type: 'openai', path: '/v1/chat/completions', method: 'GET' },
      ],
    });
  });

  it('语法错误给出行号；未知行号时省略', () => {
    expect(parseEndpointsJson('[\n  {,\n]')).toEqual({
      ok: false,
      error: 'JSON 格式错误：第 2 行',
      line: 2,
    });
    expect(parseEndpointsJson('{bad}').ok).toBe(false);
    expect(parseEndpointsJson('{bad}')).toMatchObject({ ok: false });
  });

  it('非数组、条目缺字段与 name 非字符串被拒绝', () => {
    expect(parseEndpointsJson('{}')).toEqual({ ok: false, error: '端点 JSON 必须是数组' });
    expect(parseEndpointsJson('[1]')).toEqual({
      ok: false,
      error: '第 1 条端点缺少必填字段',
    });
    expect(parseEndpointsJson('[{"type":"openai"}]')).toEqual({
      ok: false,
      error: '第 1 条端点缺少必填字段',
    });
    expect(
      parseEndpointsJson('[{"name":1,"type":"openai","path":"/v1/chat/completions"}]'),
    ).toEqual({ ok: false, error: '第 1 条端点缺少必填字段' });
    expect(
      parseEndpointsJson(
        '[{"type":"openai","path":"/a"},{"type":"anthropic","path":"/v1/messages"}]',
      ).ok,
    ).toBe(true);
  });

  it('序列化使用 2 空格缩进并可往返', () => {
    const endpoints: AiEndpoint[] = [
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ];
    const text = serializeEndpointsJson(endpoints);
    expect(text).toContain('\n  {');
    expect(parseEndpointsJson(text)).toEqual({ ok: true, endpoints });
  });
});

describe('单行端点 JSON（1a）', () => {
  it('标准 path 省略 type 时按后缀推导；自定义 path + 显式 type 保留', () => {
    expect(parseEndpointJsonLine('{"path":"/v1/chat/completions","method":"POST"}')).toEqual({
      ok: true,
      endpoint: { path: '/v1/chat/completions', method: 'POST', type: 'openai' },
    });
    expect(
      parseEndpointJsonLine('{"path":"/custom/v1/messages","type":"deepseek","method":"GET"}'),
    ).toEqual({
      ok: true,
      endpoint: { path: '/custom/v1/messages', method: 'GET', type: 'deepseek' },
    });
  });

  it('无标准后缀且无 type 拒绝；多余键/非法 method/路径拒绝', () => {
    expect(parseEndpointJsonLine('{"path":"/custom/chat"}')).toEqual({
      ok: false,
      error: '无法从路径识别类型，请在 JSON 中补充 type。',
    });
    expect(parseEndpointJsonLine('{"path":"/v1/chat/completions","name":"x"}').ok).toBe(false);
    expect(parseEndpointJsonLine('{"path":"/v1/chat/completions","method":"PATCH"}').ok).toBe(
      false,
    );
    expect(parseEndpointJsonLine('{"path":"relative"}').ok).toBe(false);
  });

  it('序列化：推导一致省略 type；自定义/显式不同保留 type', () => {
    expect(
      serializeEndpointJsonLine({ path: '/v1/messages', method: 'POST', type: 'anthropic' }),
    ).toBe('{"path":"/v1/messages","method":"POST"}');
    expect(
      serializeEndpointJsonLine({ path: '/custom/messages', method: 'POST', type: 'deepseek' }),
    ).toBe('{"path":"/custom/messages","method":"POST","type":"deepseek"}');
    expect(
      serializeEndpointJsonLine(
        { path: '/v1/chat/completions', method: 'POST', type: 'openai' },
        { includeType: true },
      ),
    ).toContain('"type":"openai"');
  });
});
