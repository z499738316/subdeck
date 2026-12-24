import assert from 'node:assert/strict';
import test from 'node:test';

const {
  anthropicResponseToOpenAi,
  anthropicToOpenAiRequest,
  anthropicMessageToSse,
  AnthropicToOpenAiStream,
  aiEndpointProtocol,
  aiEndpointSemantic,
  aiEndpointInfo,
  buildAiEndpoint,
  buildAiEndpointUrl,
  buildCountTokensEndpointPath,
  defaultAiEndpoints,
  estimateAnthropicTokens,
  findAiEndpoint,
  mapAnthropicStopReasonToOpenAi,
  normalizeAiEndpointType,
  openAiCompletionToSse,
  openAiResponseToAnthropic,
  openAiToAnthropicRequest,
  OpenAiToAnthropicStream,
  readSseEvents,
  readSseRawBlocks,
} = await import('../src/shared/ai/protocol/index.js');

type AnthropicContentBlock = {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: unknown;
};
type OpenAiToolCall = {
  id: string;
  type?: string;
  function: { name: string; arguments: string };
};
type ConvertedOpenAiRequest = {
  model?: unknown;
  stream?: unknown;
  max_tokens?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stop?: unknown;
  user?: unknown;
  tools?: Array<{ function: { name: string } }>;
  tool_choice?: unknown;
  messages: Array<{ role?: unknown; content?: unknown; tool_calls: OpenAiToolCall[] }>;
};
type ConvertedAnthropicRequest = {
  model?: unknown;
  max_tokens?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stop_sequences?: unknown;
  metadata?: unknown;
  stream?: unknown;
  system?: string;
  messages: Array<{ role?: unknown; content: AnthropicContentBlock[] }>;
  tools?: Array<{ name?: unknown; description?: unknown; input_schema?: unknown }>;
  tool_choice?: unknown;
};
type ConvertedAnthropicMessage = {
  id: string;
  type?: string;
  role?: string;
  model?: string;
  content: AnthropicContentBlock[];
  stop_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
};
type ConvertedOpenAiCompletion = {
  object?: string;
  created?: number;
  model?: string;
  choices: Array<{
    message: {
      content?: string;
      reasoning_content?: string;
      tool_calls?: OpenAiToolCall[];
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
};
type ParsedSseData = {
  message: { id: string; usage: { input_tokens: number; output_tokens: number } };
  delta: {
    type?: string;
    text?: string;
    partial_json?: string;
    signature?: string;
    stop_reason?: string;
  };
  index?: number;
  content_block: { type?: string; id?: string; name?: string };
  error: { type?: string; message?: string };
  usage: { output_tokens?: number };
};
type ParsedSseEvent = { event: string | undefined; data: ParsedSseData };
type SseChunk = {
  choices: Array<{
    delta?: {
      role?: string;
      content?: string;
      reasoning_content?: string;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
};

type AnthropicToOpenAiRequestFn = (
  body: Parameters<typeof anthropicToOpenAiRequest>[0],
  model?: unknown,
) => ReturnType<typeof anthropicToOpenAiRequest>;
type OpenAiToAnthropicRequestFn = (
  body: Parameters<typeof openAiToAnthropicRequest>[0],
  model?: unknown,
) => ReturnType<typeof openAiToAnthropicRequest>;
type OpenAiToolChoiceBody = { function?: { name?: unknown } | null; name?: unknown };

function parseSse(text: string): ParsedSseEvent[] {
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const event = lines
        .find((line) => line.startsWith('event:'))
        ?.slice(6)
        .trim();
      const data = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      return { event, data: JSON.parse(data) };
    });
}

function parseOpenAiSse(text: string) {
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data:'))
    .map((block) => block.slice(5).trim())
    .map((data) => (data === '[DONE]' ? data : JSON.parse(data)));
}

test('buildAiEndpoint 兼容 base URL 的多种写法', () => {
  assert.equal(
    buildAiEndpoint('https://api.anthropic.com', 'anthropic', 'messages'),
    'https://api.anthropic.com/v1/messages',
  );
  assert.equal(
    buildAiEndpoint('https://api.anthropic.com/v1/', 'anthropic', 'messages'),
    'https://api.anthropic.com/v1/messages',
  );
  assert.equal(
    buildAiEndpoint('https://proxy.example/v1/messages', 'anthropic', 'messages'),
    'https://proxy.example/v1/messages',
  );
  assert.equal(
    buildAiEndpoint('https://proxy.example/v1/messages', 'anthropic', 'count_tokens'),
    'https://proxy.example/v1/messages/count_tokens',
  );
  assert.equal(
    buildAiEndpoint('https://api.openai.com/v1', 'openai', 'messages'),
    'https://api.openai.com/v1/chat/completions',
  );
  assert.equal(
    buildAiEndpoint('https://api.openai.com/v1/chat/completions', 'openai', 'messages'),
    'https://api.openai.com/v1/chat/completions',
  );
  assert.equal(
    buildAiEndpoint('https://api.openai.com/v1/chat/completions', 'openai', 'models'),
    'https://api.openai.com/v1/models',
  );
  assert.equal(
    buildAiEndpoint(
      'https://azure.example/openai/deployments/demo/chat/completions?api-version=2024-10-21',
      'openai',
      'messages',
    ),
    'https://azure.example/openai/deployments/demo/chat/completions?api-version=2024-10-21',
  );
});

test('anthropicToOpenAiRequest 转换 system、工具调用与工具结果', () => {
  const request = convertAnthropicRequestFixture();
  assertAnthropicRequestConversion(request);
});

function convertAnthropicRequestFixture(): ConvertedOpenAiRequest {
  return (anthropicToOpenAiRequest as AnthropicToOpenAiRequestFn)(
    {
      model: 'claude-sonnet-4-5',
      max_tokens: 1024,
      temperature: 0.2,
      top_p: 0.9,
      stop_sequences: ['END'],
      system: [{ type: 'text', text: '你是助手' }],
      messages: [
        { role: 'user', content: '查一下天气' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '我来查询。' },
            { type: 'tool_use', id: 'toolu_1', name: 'weather', input: { city: '上海' } },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: '晴，26 度' },
            { type: 'text', text: '谢谢' },
          ],
        },
      ],
      tools: [
        {
          name: 'weather',
          description: '查询天气',
          input_schema: { type: 'object', properties: { city: { type: 'string' } } },
        },
      ],
      tool_choice: { type: 'auto' },
      metadata: { user_id: 'user-1' },
      stream: true,
    },
    'upstream-model',
  ) as ConvertedOpenAiRequest;
}

function assertAnthropicRequestConversion(request: ConvertedOpenAiRequest) {
  assert.equal(request.model, 'upstream-model');
  assert.equal(request.stream, true);
  assert.equal(request.messages[0].role, 'system');
  assert.equal(request.messages[0].content, '你是助手');
  assert.deepEqual(request.messages[1], { role: 'user', content: '查一下天气' });
  assert.equal(request.messages[2].role, 'assistant');
  assert.equal(request.messages[2].content, '我来查询。');
  assert.equal(request.messages[2].tool_calls[0].id, 'toolu_1');
  assert.equal(request.messages[2].tool_calls[0].function.name, 'weather');
  assert.deepEqual(JSON.parse(request.messages[2].tool_calls[0].function.arguments), {
    city: '上海',
  });
  assert.deepEqual(request.messages[3], {
    role: 'tool',
    tool_call_id: 'toolu_1',
    content: '晴，26 度',
  });
  assert.deepEqual(request.messages[4], { role: 'user', content: '谢谢' });
  assert.ok(request.tools);
  assert.equal(request.tools[0].function.name, 'weather');
  assert.equal(request.tool_choice, 'auto');
  assert.equal(request.max_tokens, 1024);
  assert.deepEqual(request.stop, ['END']);
  assert.equal(request.user, 'user-1');
}

test('anthropicToOpenAiRequest 转换图片与错误工具结果', () => {
  const request = (anthropicToOpenAiRequest as AnthropicToOpenAiRequestFn)({
    model: 'x',
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
          },
          {
            type: 'tool_result',
            tool_use_id: 'toolu_2',
            is_error: true,
            content: [{ type: 'text', text: '超时' }],
          },
        ],
      },
    ],
  }) as ConvertedOpenAiRequest;
  assert.equal(request.messages[0].role, 'tool');
  assert.equal(request.messages[0].content, 'Error: 超时');
  assert.deepEqual(request.messages[1], {
    role: 'user',
    content: [
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,AAAA' },
      },
    ],
  });
});

test('openAiResponseToAnthropic 映射文本、工具、停止原因与用量', () => {
  const message = openAiResponseToAnthropic(
    {
      id: 'chatcmpl-1',
      model: 'upstream-model',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: '稍等',
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'lookup', arguments: '{"q":"abc"}' },
              },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 30,
        prompt_tokens_details: { cached_tokens: 20 },
      },
    },
    { model: 'fallback-model' },
  ) as ConvertedAnthropicMessage;

  assert.match(message.id, /^msg_/);
  assert.equal(message.type, 'message');
  assert.equal(message.role, 'assistant');
  // 2026-12-20 D-01：调用方传入的对外名优先，上游回显名只作兜底（旧断言为 'upstream-model'）。
  assert.equal(message.model, 'fallback-model');
  assert.equal(message.stop_reason, 'tool_use');
  assert.deepEqual(message.content[0], { type: 'text', text: '稍等' });
  assert.equal(message.content[1].type, 'tool_use');
  assert.equal(message.content[1].name, 'lookup');
  assert.deepEqual(message.content[1].input, { q: 'abc' });
  assert.deepEqual(message.usage, {
    input_tokens: 100,
    output_tokens: 30,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 20,
  });
});

test('D-01 openAiResponseToAnthropic：对外名优先于上游回显名，未传/空串时回显兜底', () => {
  const upstream = {
    id: 'chatcmpl-d01',
    model: 'upstream-real-model',
    choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 1 },
  };
  const primary = openAiResponseToAnthropic(upstream, { model: 'public-alias' });
  assert.equal(primary.model, 'public-alias', '调用方对外名优先');

  // 未配置映射时调用方传空串/undefined：回落上游回显名（与修复前一致的兜底语义）。
  assert.equal(openAiResponseToAnthropic(upstream).model, 'upstream-real-model');
  assert.equal(openAiResponseToAnthropic(upstream, { model: '' }).model, 'upstream-real-model');
  assert.equal(
    openAiResponseToAnthropic(upstream, { model: undefined }).model,
    'upstream-real-model',
  );
  // 上游也未携带 model：保持空串，不凭空造名。
  assert.equal(openAiResponseToAnthropic({ choices: [] }, { model: '' }).model, '');
  assert.equal(
    openAiResponseToAnthropic({ choices: [] }, { model: 'public-alias' }).model,
    'public-alias',
  );
});

test('OpenAiToAnthropicStream 输出文本与工具调用事件', () => {
  const converter = new OpenAiToAnthropicStream({
    model: 'upstream-model',
    inputTokens: 42,
  });
  let output = converter.start();
  output += converter.pushChunk({
    choices: [{ delta: { role: 'assistant', content: '你好' }, finish_reason: null }],
  });
  output += converter.pushChunk({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_9',
              type: 'function',
              function: { name: 'search', arguments: '{"q":' },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });
  output += converter.pushChunk({
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, function: { arguments: '"hello"}' } }],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  });
  output += converter.finish();

  assertOpenAiToAnthropicEvents(parseSse(output));
});

function assertOpenAiToAnthropicEvents(events: ParsedSseEvent[]) {
  assert.equal(events[0].event, 'message_start');
  assert.equal(events[0].data.message.usage.input_tokens, 42);
  assert.ok(
    events.some(
      (item) => item.event === 'content_block_delta' && item.data.delta.type === 'text_delta',
    ),
  );
  const toolStart = events.find(
    (item) => item.event === 'content_block_start' && item.data.content_block.type === 'tool_use',
  );
  assert.ok(toolStart);
  assert.equal(toolStart.data.content_block.id, 'call_9');
  assert.equal(toolStart.data.content_block.name, 'search');
  const toolDelta = events.find(
    (item) => item.event === 'content_block_delta' && item.data.delta.type === 'input_json_delta',
  );
  assert.ok(toolDelta);
  assert.equal(toolDelta.data.delta.partial_json, '{"q":"hello"}');
  const delta = events.find((item) => item.event === 'message_delta');
  assert.ok(delta);
  assert.equal(delta.data.delta.stop_reason, 'tool_use');
  assert.equal(delta.data.usage.output_tokens, 20);
  assert.equal(events[events.length - 1].event, 'message_stop');
}

test('OpenAiToAnthropicStream 把流内 error 对象转换为 Anthropic 错误事件', () => {
  const converter = new OpenAiToAnthropicStream({ model: 'm', inputTokens: 3 });
  const output = converter.pushChunk({ error: { message: 'rate limited' } });
  const events = parseSse(output);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'error');
  assert.equal(events[0].data.error.type, 'api_error');
  assert.equal(events[0].data.error.message, 'rate limited');
  assert.equal(converter.finish(), '');
});

test('anthropicMessageToSse 把非流式响应包装成完整事件序列', () => {
  const text = anthropicMessageToSse({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'm',
    content: [
      { type: 'text', text: 'hi' },
      { type: 'tool_use', id: 'toolu_3', name: 'go', input: { a: 1 } },
    ],
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  const events = parseSse(text);
  assert.equal(events[0].event, 'message_start');
  assert.equal(events[0].data.message.id, 'msg_test');
  const textDelta = events.find((item) => item.event === 'content_block_delta');
  assert.ok(textDelta);
  assert.equal(textDelta.data.delta.text, 'hi');
  const toolDelta = events.find((item) => item.data?.delta?.type === 'input_json_delta');
  assert.ok(toolDelta);
  assert.ok(toolDelta.data.delta.partial_json);
  assert.deepEqual(JSON.parse(toolDelta.data.delta.partial_json), { a: 1 });
  const messageDelta = events.find((item) => item.event === 'message_delta');
  assert.ok(messageDelta);
  assert.equal(messageDelta.data.delta.stop_reason, 'tool_use');
  assert.equal(events[events.length - 1].event, 'message_stop');
});

test('anthropicMessageToSse 在 thinking 块结束前下发 signature_delta', () => {
  const events = parseSse(
    anthropicMessageToSse({
      id: 'msg_sig',
      type: 'message',
      role: 'assistant',
      model: 'm',
      content: [
        { type: 'thinking', thinking: 'reason', signature: 'SIGNATURE-ABC' },
        { type: 'text', text: 'hi' },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  );

  const signatureDeltas = events.filter((item) => item.data?.delta?.type === 'signature_delta');
  assert.equal(signatureDeltas.length, 1);
  assert.equal(signatureDeltas[0].data.index, 0);
  assert.equal(signatureDeltas[0].data.delta.signature, 'SIGNATURE-ABC');

  const signatureIndex = events.indexOf(signatureDeltas[0]);
  const thinkingDeltaIndex = events.findIndex(
    (item) => item.data?.delta?.type === 'thinking_delta' && item.data.index === 0,
  );
  const stopIndex = events.findIndex(
    (item) => item.event === 'content_block_stop' && item.data.index === 0,
  );
  assert.ok(thinkingDeltaIndex >= 0);
  assert.ok(thinkingDeltaIndex < signatureIndex);
  assert.ok(signatureIndex < stopIndex);
  assert.equal(events[stopIndex - 1], signatureDeltas[0]);
});

test('anthropicMessageToSse 在 thinking 为空时仍下发 signature_delta', () => {
  const events = parseSse(
    anthropicMessageToSse({
      id: 'msg_sig_empty',
      type: 'message',
      role: 'assistant',
      model: 'm',
      content: [{ type: 'thinking', thinking: '', signature: 'SIGNATURE-EMPTY' }],
      stop_reason: 'end_turn',
    }),
  );

  const signatureDeltas = events.filter((item) => item.data?.delta?.type === 'signature_delta');
  assert.equal(signatureDeltas.length, 1);
  assert.equal(signatureDeltas[0].data.index, 0);
  assert.equal(signatureDeltas[0].data.delta.signature, 'SIGNATURE-EMPTY');
  assert.equal(events.filter((item) => item.data?.delta?.type === 'thinking_delta').length, 0);
});

test('anthropicMessageToSse 在没有签名时不发送空 signature_delta', () => {
  const events = parseSse(
    anthropicMessageToSse({
      id: 'msg_no_sig',
      type: 'message',
      role: 'assistant',
      model: 'm',
      content: [{ type: 'thinking', thinking: 'reason' }],
      stop_reason: 'end_turn',
    }),
  );
  assert.equal(events.filter((item) => item.data?.delta?.type === 'signature_delta').length, 0);
});

/* ------------------------- A29：OpenAI → Anthropic reasoning 映射 ------------------------- */

function parsedThinkingBlocks(events: ParsedSseEvent[]) {
  return events.filter(
    (item) => item.event === 'content_block_start' && item.data.content_block?.type === 'thinking',
  );
}

test('A29 OpenAiToAnthropicStream：reasoning_content 增量映射为 thinking 块', () => {
  const converter = new OpenAiToAnthropicStream({ model: 'upstream-model', inputTokens: 10 });
  let output = converter.start();
  output += converter.pushChunk({
    choices: [{ delta: { role: 'assistant', reasoning_content: '第一步' }, finish_reason: null }],
  });
  output += converter.pushChunk({
    choices: [{ delta: { reasoning_content: '、第二步' }, finish_reason: null }],
  });
  output += converter.pushChunk({
    choices: [{ delta: { content: '答案是 4' }, finish_reason: 'stop' }],
  });
  output += converter.finish();

  const events = parseSse(output);
  const thinkingStarts = parsedThinkingBlocks(events);
  assert.equal(thinkingStarts.length, 1, '多段 reasoning 增量复用同一 thinking 块');
  const thinkingIndex = thinkingStarts[0].data.index as number;
  // thinking 块位于正文块之前。
  const textStart = events.find(
    (item) => item.event === 'content_block_start' && item.data.content_block?.type === 'text',
  );
  assert.ok(textStart);
  assert.ok(thinkingIndex < (textStart.data.index as number));
  // thinking_delta 增量拼接 == 上游 reasoning_content 拼接。
  const thinkingDeltas = events.filter(
    (item) =>
      item.event === 'content_block_delta' &&
      item.data.index === thinkingIndex &&
      item.data.delta?.type === 'thinking_delta',
  );
  assert.deepEqual(
    thinkingDeltas.map((item) => (item.data.delta as { thinking?: string }).thinking),
    ['第一步', '、第二步'],
  );
  // 块内无 signature，事件序列无 signature_delta。
  assert.equal('signature' in thinkingStarts[0].data.content_block, false);
  assert.equal(
    events.some((item) => item.data?.delta?.type === 'signature_delta'),
    false,
  );
  // 块成对闭合。
  assert.ok(
    events.some((item) => item.event === 'content_block_stop' && item.data.index === thinkingIndex),
  );
  // 正文与收尾与基线一致。
  const textDelta = events.find(
    (item) => item.event === 'content_block_delta' && item.data.delta?.type === 'text_delta',
  );
  assert.equal((textDelta?.data.delta as { text?: string })?.text, '答案是 4');
  const messageDelta = events.find((item) => item.event === 'message_delta');
  assert.equal(messageDelta?.data.delta?.stop_reason, 'end_turn');
  assert.equal(events[events.length - 1].event, 'message_stop');
});

test('A29 OpenAiToAnthropicStream：reasoning 与工具调用并存时 thinking 块在前', () => {
  const converter = new OpenAiToAnthropicStream({ model: 'm' });
  let output = converter.pushChunk({
    choices: [{ delta: { reasoning_content: 'think' }, finish_reason: null }],
  });
  output += converter.pushChunk({
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, id: 'call_1', function: { name: 'go', arguments: '{}' } }],
        },
        finish_reason: 'tool_calls',
      },
    ],
  });
  output += converter.finish();
  const events = parseSse(output);
  const kinds = events
    .filter((item) => item.event === 'content_block_start')
    .map((item) => item.data.content_block?.type);
  assert.deepEqual(kinds, ['thinking', 'tool_use']);
  assert.equal(
    events.some((item) => item.data?.delta?.type === 'signature_delta'),
    false,
  );
});

test('A29 openAiResponseToAnthropic：reasoning_content 映射为 content 首项 thinking 块', () => {
  const message = openAiResponseToAnthropic(
    {
      id: 'chatcmpl-r1',
      model: 'upstream-model',
      choices: [
        {
          finish_reason: 'stop',
          message: { content: '正文', reasoning_content: '思考内容' },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    },
    { model: 'public-model' },
  ) as ConvertedAnthropicMessage;

  assert.equal(message.content[0].type, 'thinking');
  assert.equal(message.content[0].thinking, '思考内容');
  assert.equal('signature' in message.content[0], false);
  assert.equal(message.content[1].type, 'text');
  assert.equal(message.content[1].text, '正文');
  assert.equal(message.stop_reason, 'end_turn');

  // 合成 SSE 分支：thinking 块 → thinking_delta，无 signature_delta。
  const events = parseSse(anthropicMessageToSse(message));
  const thinkingStart = parsedThinkingBlocks(events);
  assert.equal(thinkingStart.length, 1);
  const thinkingDeltas = events.filter((item) => item.data?.delta?.type === 'thinking_delta');
  assert.equal(thinkingDeltas.length, 1);
  assert.equal((thinkingDeltas[0].data.delta as { thinking?: string }).thinking, '思考内容');
  assert.equal(
    events.some((item) => item.data?.delta?.type === 'signature_delta'),
    false,
  );
  const textDelta = events.find(
    (item) => item.event === 'content_block_delta' && item.data.delta?.type === 'text_delta',
  );
  assert.equal((textDelta?.data.delta as { text?: string })?.text, '正文');
});

test('A29 无 reasoning_content 时输出与修复前一致（流式与非流式）', () => {
  // 非流式：无 reasoning_content → content 不含 thinking 块。
  const message = openAiResponseToAnthropic({
    id: 'chatcmpl-plain',
    model: 'upstream-model',
    choices: [{ finish_reason: 'stop', message: { content: '仅正文' } }],
    usage: { prompt_tokens: 3, completion_tokens: 1 },
  }) as ConvertedAnthropicMessage;
  assert.deepEqual(
    message.content.map((block) => block.type),
    ['text'],
  );
  assert.equal(message.content[0].text, '仅正文');

  // 流式：无 reasoning_content → 事件序列不含 thinking 块或 thinking_delta。
  const converter = new OpenAiToAnthropicStream({ model: 'm', inputTokens: 5 });
  let output = converter.start();
  output += converter.pushChunk({
    choices: [{ delta: { role: 'assistant', content: 'hi' }, finish_reason: null }],
  });
  output += converter.finish();
  const events = parseSse(output);
  assert.equal(parsedThinkingBlocks(events).length, 0);
  assert.equal(
    events.some((item) => item.data?.delta?.type === 'thinking_delta'),
    false,
  );
  const textDelta = events.find(
    (item) => item.event === 'content_block_delta' && item.data.delta?.type === 'text_delta',
  );
  assert.equal((textDelta?.data.delta as { text?: string })?.text, 'hi');
  // content 增量数组形态（openAiPartsToText 路径）同样不受影响。
  const converter2 = new OpenAiToAnthropicStream({ model: 'm' });
  const output2 =
    converter2.pushChunk({
      choices: [
        {
          delta: {
            content: [{ type: 'text', text: 'parts' }],
          } as unknown as SseChunk['choices'][0]['delta'],
          finish_reason: null,
        },
      ],
    }) + converter2.finish();
  const events2 = parseSse(output2);
  const textDelta2 = events2.find(
    (item) => item.event === 'content_block_delta' && item.data.delta?.type === 'text_delta',
  );
  assert.equal((textDelta2?.data.delta as { text?: string })?.text, 'parts');
});

test('readSseEvents 处理跨块边界与 [DONE]', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"a"',
    '}}]}\n\ndata: {"choices":[]}\n\n',
    'data: [DONE]\n\n',
    'data: {"ignored":true}\n\n',
  ];
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const events: string[] = [];
  for await (const data of readSseEvents(stream)) events.push(data as string);
  assert.equal(events.length, 2);
  assert.deepEqual(JSON.parse(events[0]).choices[0].delta.content, 'a');
});

test('readSseEvents withEvent 返回事件名，便于识别 event: error', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'event: message\ndata: {"choices":[]}\n\nevent:error\ndata: {"message":"boom"}\n\n',
        ),
      );
      controller.close();
    },
  });
  const events = [];
  for await (const frame of readSseEvents(stream, { withEvent: true })) events.push(frame);
  assert.deepEqual(events, [
    { event: 'message', data: '{"choices":[]}' },
    { event: 'error', data: '{"message":"boom"}' },
  ]);
});

test('readSseEvents 在 withEvent 模式保留空 data 的 event 帧，默认模式仍跳过', async () => {
  const encoder = new TextEncoder();
  const build = () =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: error\n\ndata: {"ok":1}\n\n'));
        controller.close();
      },
    });

  const frames = [];
  for await (const frame of readSseEvents(build(), { withEvent: true })) frames.push(frame);
  assert.deepEqual(frames, [
    { event: 'error', data: '' },
    { event: '', data: '{"ok":1}' },
  ]);

  const plains = [];
  for await (const data of readSseEvents(build())) plains.push(data);
  assert.deepEqual(plains, ['{"ok":1}']);
});

test('readSseEvents 在 withEvent 模式不把 event: error + [DONE] 当成正常结束', async () => {
  const encoder = new TextEncoder();
  const build = () =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: error\ndata: [DONE]\n\n'));
        controller.close();
      },
    });

  const frames = [];
  for await (const frame of readSseEvents(build(), { withEvent: true })) frames.push(frame);
  assert.deepEqual(frames, [{ event: 'error', data: '[DONE]' }]);

  // 默认模式拿不到事件名，仍按 OpenAI 结束标记处理。
  const plains = [];
  for await (const data of readSseEvents(build())) plains.push(data);
  assert.deepEqual(plains, []);
});

test('readSseEvents 在 EOF 缺少结尾空行时同样把非 error 事件 + [DONE] 当结束标记', async () => {
  const encoder = new TextEncoder();
  const build = (body: string) =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    });

  let done = 0;
  const frames = [];
  for await (const frame of readSseEvents(build('event: message\ndata: [DONE]'), {
    withEvent: true,
    onDone: () => {
      done += 1;
    },
  })) {
    frames.push(frame);
  }
  assert.deepEqual(frames, []);
  assert.equal(done, 1);

  // CR 行终止符的尾部同样成立。
  let crDone = 0;
  const crFrames = [];
  for await (const frame of readSseEvents(build('event: message\rdata: [DONE]\r'), {
    withEvent: true,
    onDone: () => {
      crDone += 1;
    },
  })) {
    crFrames.push(frame);
  }
  assert.deepEqual(crFrames, []);
  assert.equal(crDone, 1);

  // `event: error` + [DONE] 在 EOF 分支也不能被当成正常结束。
  let errDone = 0;
  const errFrames = [];
  for await (const frame of readSseEvents(build('event: error\ndata: [DONE]'), {
    withEvent: true,
    onDone: () => {
      errDone += 1;
    },
  })) {
    errFrames.push(frame);
  }
  assert.deepEqual(errFrames, [{ event: 'error', data: '[DONE]' }]);
  assert.equal(errDone, 0);
});

test('readSseEvents 兼容 CR 与 CRLF 行终止符（含跨 chunk 的 CRLF）', async () => {
  const encoder = new TextEncoder();
  // 第一块以单独的 CR 结尾，下一块以 LF 开头，组成跨 chunk 的 CRLF。
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: message\rdata: {"a":1}\r\rdata: {"b":2}\r'));
      controller.enqueue(encoder.encode('\n\r\n'));
      controller.close();
    },
  });
  const frames = [];
  for await (const frame of readSseEvents(stream, { withEvent: true })) frames.push(frame);
  assert.deepEqual(frames, [
    { event: 'message', data: '{"a":1}' },
    { event: '', data: '{"b":2}' },
  ]);

  // 纯 CR 的 event-only 错误帧也必须保留，不能被当成空流。
  const crOnly = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: error\r\r'));
      controller.close();
    },
  });
  const errorFrames = [];
  for await (const frame of readSseEvents(crOnly, { withEvent: true })) errorFrames.push(frame);
  assert.deepEqual(errorFrames, [{ event: 'error', data: '' }]);
});

test('estimateAnthropicTokens 返回正数并计入工具定义', () => {
  const small = estimateAnthropicTokens({
    messages: [{ role: 'user', content: 'hello' }],
  });
  const large = estimateAnthropicTokens({
    messages: [{ role: 'user', content: 'hello' }],
    tools: [{ name: 'tool', description: 'x'.repeat(400), input_schema: { type: 'object' } }],
  });
  assert.ok(small > 0);
  assert.ok(large > small);
});

test('readSseRawBlocks 保留事件名并处理跨 chunk 边界', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\ndata: {"a":1}\n'));
      controller.enqueue(encoder.encode('\nevent: error\ndata: {"b":2}\n\n'));
      controller.enqueue(encoder.encode('event: message_stop\ndata: {"c":3}'));
      controller.close();
    },
  });
  const blocks = [];
  for await (const block of readSseRawBlocks(stream)) blocks.push(block);
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /^event: message_start/);
  assert.match(blocks[1], /^event: error/);
  assert.match(blocks[2], /^event: message_stop/);
});

test('readSseRawBlocks 兼容 CR 与 CRLF 行终止符', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: message_start\rdata: {"a":1}\r\r'));
      controller.enqueue(encoder.encode('event: error\r'));
      controller.enqueue(encoder.encode('data: {"b":2}\r\r'));
      controller.close();
    },
  });
  const blocks = [];
  for await (const block of readSseRawBlocks(stream)) blocks.push(block);
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^event: message_start/);
  assert.match(blocks[1], /^event: error\ndata: \{"b":2\}$/);
});

test('openAiToAnthropicRequest 转换消息、工具与采样参数', () => {
  const request = buildOpenAiAnthropicRequest();
  assertOpenAiAnthropicRequest(request);
});

function buildOpenAiAnthropicRequest(): ConvertedAnthropicRequest {
  return (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)(
    {
      model: 'client-model',
      max_completion_tokens: 128,
      temperature: 0.2,
      top_p: 0.9,
      stop: ['END'],
      user: 'user-1',
      stream: true,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: '系统提示' },
        {
          role: 'user',
          content: [
            { type: 'text', text: '查天气' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
        {
          role: 'assistant',
          content: '好的',
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'weather', arguments: '{"city":"上海"}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'call_1', content: '晴' },
        { role: 'user', content: '谢谢' },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'weather',
            description: '查询天气',
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: 'weather' } } as OpenAiToolChoiceBody,
      parallel_tool_calls: false,
    },
    'upstream-model',
  ) as ConvertedAnthropicRequest;
}

function assertOpenAiAnthropicRequest(request: ConvertedAnthropicRequest) {
  assert.equal(request.model, 'upstream-model');
  assert.equal(request.max_tokens, 128);
  assert.equal(request.temperature, 0.2);
  assert.equal(request.top_p, 0.9);
  assert.deepEqual(request.stop_sequences, ['END']);
  assert.deepEqual(request.metadata, { user_id: 'user-1' });
  assert.equal(request.stream, true);
  assert.ok(request.system);
  assert.match(request.system, /系统提示/);
  assert.match(request.system, /valid JSON object/);
  assert.deepEqual(request.messages[0], {
    role: 'user',
    content: [
      { type: 'text', text: '查天气' },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
      },
    ],
  });
  assert.equal(request.messages[1].role, 'assistant');
  assert.deepEqual(request.messages[1].content[0], { type: 'text', text: '好的' });
  assert.deepEqual(request.messages[1].content[1], {
    type: 'tool_use',
    id: 'call_1',
    name: 'weather',
    input: { city: '上海' },
  });
  assert.deepEqual(request.messages[2], {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '晴' }],
  });
  assert.deepEqual(request.messages[3], {
    role: 'user',
    content: [{ type: 'text', text: '谢谢' }],
  });
  assert.deepEqual(request.tools, [
    {
      name: 'weather',
      description: '查询天气',
      input_schema: { type: 'object', properties: { city: { type: 'string' } } },
    },
  ]);
  assert.deepEqual(request.tool_choice, {
    type: 'tool',
    name: 'weather',
    disable_parallel_tool_use: true,
  });
}

test('openAiToAnthropicRequest 默认 max_tokens 并支持 tool_choice=none', () => {
  const request = (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)({
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'tool' } }],
    tool_choice: 'none',
  });
  assert.equal(request.max_tokens, 4096);
  assert.equal(request.tools, undefined);
  assert.equal(request.system, undefined);
});

test('openAiToAnthropicRequest 在省略 tool_choice 时保留禁止并行工具调用', () => {
  const request = (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)({
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'tool' } }],
    parallel_tool_calls: false,
  });
  assert.deepEqual(request.tool_choice, {
    type: 'auto',
    disable_parallel_tool_use: true,
  });
});

test('openAiToAnthropicRequest 兼容旧版 function_call 的 tool_use_id', () => {
  const request = (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)({
    messages: [
      { role: 'user', content: '查天气' },
      {
        role: 'assistant',
        content: null,
        function_call: { name: 'weather', arguments: '{"city":"上海"}' },
      },
      { role: 'function', name: 'weather', content: '晴' },
    ],
  }) as ConvertedAnthropicRequest;
  const toolUse = request.messages[1].content.find((block) => block.type === 'tool_use');
  const toolResult = request.messages[2].content[0];
  assert.ok(toolUse);
  assert.ok(toolUse.id);
  assert.match(toolUse.id, /^toolu_legacy_/);
  assert.equal(toolUse.name, 'weather');
  assert.deepEqual(toolUse.input, { city: '上海' });
  assert.equal(toolResult.type, 'tool_result');
  assert.equal(toolResult.tool_use_id, toolUse.id);
});

test('openAiToAnthropicRequest 把只有 system 的请求转换为 user 消息', () => {
  const request = (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)({
    messages: [{ role: 'system', content: '只回答暗号' }],
  });
  assert.equal(request.system, undefined);
  assert.deepEqual(request.messages, [
    { role: 'user', content: [{ type: 'text', text: '只回答暗号' }] },
  ]);
});

test('openAiToAnthropicRequest 将 temperature 限制在 Anthropic 范围', () => {
  const high = (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)({
    messages: [{ role: 'user', content: 'hi' }],
    temperature: 1.5,
  });
  const low = (openAiToAnthropicRequest as OpenAiToAnthropicRequestFn)({
    messages: [{ role: 'user', content: 'hi' }],
    temperature: -0.2,
  });
  assert.equal(high.temperature, 1);
  assert.equal(low.temperature, 0);
});

test('anthropicResponseToOpenAi 映射文本、思考、工具调用与用量', () => {
  const response = anthropicResponseToOpenAi(
    {
      id: 'msg_1',
      model: 'claude-upstream',
      content: [
        { type: 'text', text: '你好' },
        { type: 'thinking', thinking: '先思考' },
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'weather',
          input: { city: '上海' },
        },
      ],
      stop_reason: 'tool_use',
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 3,
        output_tokens: 5,
      },
    },
    { created: 123 },
  ) as ConvertedOpenAiCompletion;

  assert.equal(response.object, 'chat.completion');
  assert.equal(response.created, 123);
  assert.equal(response.model, 'claude-upstream');
  assert.equal(response.choices[0].message.content, '你好');
  assert.equal(response.choices[0].message.reasoning_content, '先思考');
  assert.deepEqual(response.choices[0].message.tool_calls, [
    {
      id: 'toolu_1',
      type: 'function',
      function: { name: 'weather', arguments: '{"city":"上海"}' },
    },
  ]);
  assert.equal(response.choices[0].finish_reason, 'tool_calls');
  assert.deepEqual(response.usage, {
    prompt_tokens: 15,
    completion_tokens: 5,
    total_tokens: 20,
    prompt_tokens_details: { cached_tokens: 2 },
  });
});

test('D-01 anthropicResponseToOpenAi：对外名优先于上游回显名，未传时回显兜底', () => {
  const upstream = {
    id: 'msg_d01',
    model: 'claude-upstream-real',
    content: [{ type: 'text', text: 'hi' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 3, output_tokens: 1 },
  };
  const primary = anthropicResponseToOpenAi(upstream, { model: 'public-alias', created: 7 });
  assert.equal(primary.model, 'public-alias', '调用方对外名优先');
  assert.equal(primary.created, 7, '其余转换字段不受影响');
  // 未配置映射：调用方不传 model → 回落上游回显名（上方既有用例同为该兜底语义）。
  assert.equal(anthropicResponseToOpenAi(upstream).model, 'claude-upstream-real');
  assert.equal(anthropicResponseToOpenAi(upstream, { model: '' }).model, 'claude-upstream-real');
  // 上游未携带 model：保持空串。
  assert.equal(anthropicResponseToOpenAi({ content: [] }, { model: '' }).model, '');
});

test('mapAnthropicStopReasonToOpenAi 覆盖常见结束原因', () => {
  assert.equal(mapAnthropicStopReasonToOpenAi('end_turn'), 'stop');
  assert.equal(mapAnthropicStopReasonToOpenAi('max_tokens'), 'length');
  assert.equal(mapAnthropicStopReasonToOpenAi('tool_use'), 'tool_calls');
  assert.equal(mapAnthropicStopReasonToOpenAi('refusal'), 'content_filter');
  assert.equal(mapAnthropicStopReasonToOpenAi(null, true), 'tool_calls');
  assert.equal(mapAnthropicStopReasonToOpenAi(null, false), 'stop');
});

test('AnthropicToOpenAiStream 转换文本、思考与工具调用流', () => {
  const { stream, out } = buildAnthropicToOpenAiStreamOutput();
  assertAnthropicToOpenAiStreamOutput({ stream, out });
});

function buildAnthropicToOpenAiStreamOutput() {
  const stream = new AnthropicToOpenAiStream({
    model: 'claude-upstream',
    created: 123,
    includeUsage: true,
  });
  let out = stream.start();
  out += stream.pushEvent({
    type: 'message_start',
    message: {
      usage: { input_tokens: 10, cache_read_input_tokens: 2, output_tokens: 1 },
    },
  });
  out += stream.pushEvent({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Hello' },
  });
  out += stream.pushEvent({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: '想一想' },
  });
  out += stream.pushEvent({
    type: 'content_block_start',
    index: 1,
    content_block: { type: 'tool_use', id: 'toolu_1', name: 'weather' },
  });
  out += stream.pushEvent({
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json: '{"city":' },
  });
  out += stream.pushEvent({
    type: 'message_delta',
    delta: { stop_reason: 'tool_use' },
    usage: { output_tokens: 5 },
  });
  out += stream.finish();
  return { stream, out };
}

function assertAnthropicToOpenAiStreamOutput({
  stream,
  out,
}: {
  stream: InstanceType<typeof AnthropicToOpenAiStream>;
  out: string;
}) {
  const events = parseOpenAiSse(out);
  assert.equal(events.at(-1), '[DONE]');
  const chunks = events.slice(0, -1);
  assert.equal(chunks[0].object, 'chat.completion.chunk');
  assert.deepEqual(chunks[0].choices[0].delta, { role: 'assistant', content: '' });
  assert.equal(
    chunks.find((chunk: SseChunk) => chunk.choices[0]?.delta?.content === 'Hello').choices[0].delta
      .content,
    'Hello',
  );
  assert.equal(
    chunks.find((chunk: SseChunk) => chunk.choices[0]?.delta?.reasoning_content === '想一想')
      .choices[0].delta.reasoning_content,
    '想一想',
  );
  const toolStart = chunks.find(
    (chunk: SseChunk) => chunk.choices[0]?.delta?.tool_calls?.[0]?.id === 'toolu_1',
  );
  assert.equal(toolStart.choices[0].delta.tool_calls[0].function.name, 'weather');
  const toolArgs = chunks.find(
    (chunk: SseChunk) => chunk.choices[0]?.delta?.tool_calls?.[0]?.function?.arguments,
  );
  assert.equal(toolArgs.choices[0].delta.tool_calls[0].function.arguments, '{"city":');
  const finalChunk = chunks.find((chunk: SseChunk) => chunk.choices[0]?.finish_reason);
  assert.equal(finalChunk.choices[0].finish_reason, 'tool_calls');
  const usageChunk = chunks.find((chunk: SseChunk) => chunk.usage);
  assert.deepEqual(usageChunk.usage, {
    prompt_tokens: 12,
    completion_tokens: 5,
    total_tokens: 17,
    prompt_tokens_details: { cached_tokens: 2 },
  });
  assert.equal(stream.finish(), '');
}

test('AnthropicToOpenAiStream 使用调用方 inputTokens 兜底并优先上游实际值', () => {
  const fallback = new AnthropicToOpenAiStream({
    model: 'm',
    created: 1,
    includeUsage: true,
    inputTokens: 1234,
  });
  fallback.start();
  fallback.pushEvent({ type: 'message_start', message: { usage: { output_tokens: 1 } } });
  fallback.pushEvent({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 2 },
  });
  const fallbackUsage = parseOpenAiSse(fallback.finish()).find(
    (event: SseChunk) => event.usage,
  )?.usage;
  assert.equal(fallbackUsage.prompt_tokens, 1234);

  const actual = new AnthropicToOpenAiStream({
    model: 'm',
    created: 1,
    includeUsage: true,
    inputTokens: 1234,
  });
  actual.start();
  actual.pushEvent({
    type: 'message_start',
    message: { usage: { input_tokens: 10, output_tokens: 1 } },
  });
  actual.pushEvent({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 2 },
  });
  const actualUsage = parseOpenAiSse(actual.finish()).find((event: SseChunk) => event.usage)?.usage;
  assert.equal(actualUsage.prompt_tokens, 10);
  assert.equal(actualUsage.completion_tokens, 2);
});

test('AnthropicToOpenAiStream 的 error 事件输出 OpenAI 错误块并结束', () => {
  const stream = new AnthropicToOpenAiStream({ model: 'm', created: 1 });
  stream.start();
  const out = stream.pushEvent({
    type: 'error',
    error: { type: 'api_error', message: '上游中断' },
  });
  assert.match(out, /"error":\{"message":"上游中断","type":"api_error"\}/);
  assert.match(out, /data: \[DONE\]/);
});

test('openAiCompletionToSse 把非流式响应合成为标准 SSE', () => {
  const out = openAiCompletionToSse(
    {
      id: 'chatcmpl-1',
      created: 9,
      model: 'm',
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'hi',
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'f', arguments: '{}' },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    },
    { includeUsage: true },
  );

  const events = parseOpenAiSse(out);
  assert.equal(events.at(-1), '[DONE]');
  const chunks = events.slice(0, -1);
  assert.equal(chunks[0].choices[0].delta.role, 'assistant');
  assert.equal(
    chunks.find((chunk: SseChunk) => chunk.choices[0]?.delta?.content === 'hi').choices[0].delta
      .content,
    'hi',
  );
  assert.equal(
    chunks.find((chunk: SseChunk) => chunk.choices[0]?.delta?.tool_calls).choices[0].delta
      .tool_calls[0].function.name,
    'f',
  );
  assert.equal(chunks.at(-2).choices[0].finish_reason, 'tool_calls');
  assert.deepEqual(chunks.at(-1).usage, {
    prompt_tokens: 2,
    completion_tokens: 1,
    total_tokens: 3,
  });
});

test('buildAiEndpointUrl 支持根地址、相对路径、/v1 去重与完整端点地址', () => {
  assert.equal(
    buildAiEndpointUrl('https://api.deepseek.com', '/v1/chat/completions'),
    'https://api.deepseek.com/v1/chat/completions',
  );
  assert.equal(
    buildAiEndpointUrl('https://api.deepseek.com', 'anthropic/v1/messages'),
    'https://api.deepseek.com/anthropic/v1/messages',
  );
  assert.equal(
    buildAiEndpointUrl('https://api.openai.com/v1/', '/v1/responses'),
    'https://api.openai.com/v1/responses',
  );
  assert.equal(
    buildAiEndpointUrl('https://api.deepseek.com/anthropic', '/v1/messages'),
    'https://api.deepseek.com/anthropic/v1/messages',
  );
  assert.equal(
    buildAiEndpointUrl('https://api.anthropic.com/v1/messages', '/v1/messages'),
    'https://api.anthropic.com/v1/messages',
  );
  assert.equal(
    buildAiEndpointUrl('https://upstream.example/proxy', '/v1/responses/compact'),
    'https://upstream.example/proxy/v1/responses/compact',
  );
});

test('buildAiEndpointUrl 保留 base 的查询参数并丢弃锚点', () => {
  const url = buildAiEndpointUrl(
    'https://upstream.example/v1?region=hk#frag',
    '/v1/chat/completions',
  );
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/v1/chat/completions');
  assert.equal(parsed.search, '?region=hk');
  assert.equal(parsed.hash, '');
});

test('buildAiEndpointUrl 把端点路径中的查询参数写入 search', () => {
  const url = buildAiEndpointUrl(
    'https://resource.openai.azure.com',
    '/openai/deployments/dep/audio/speech?api-version=2024-02-15-preview',
  );
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/openai/deployments/dep/audio/speech');
  assert.equal(parsed.search, '?api-version=2024-02-15-preview');
  assert.equal(url.includes('%3F'), false);
});

test('buildCountTokensEndpointPath 从 Anthropic Messages 路径派生', () => {
  assert.equal(buildCountTokensEndpointPath(null), '/v1/messages/count_tokens');
  assert.equal(buildCountTokensEndpointPath({ path: '/v1/messages' }), '/v1/messages/count_tokens');
  assert.equal(
    buildCountTokensEndpointPath({ path: '/anthropic/v1/messages/' }),
    '/anthropic/v1/messages/count_tokens',
  );
  assert.equal(
    buildCountTokensEndpointPath({ path: '/v1/messages/count_tokens' }),
    '/v1/messages/count_tokens',
  );
});

test('defaultAiEndpoints、aiEndpointProtocol 与 findAiEndpoint 兼容旧协议字段', () => {
  assert.deepEqual(defaultAiEndpoints('anthropic'), [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  assert.deepEqual(defaultAiEndpoints('openai'), [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);

  const mixed = [
    { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    { type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ];
  assert.equal(aiEndpointProtocol(mixed), 'anthropic');
  assert.equal(aiEndpointProtocol([{ type: 'openai-response' }]), 'openai');
  assert.equal(aiEndpointProtocol([], 'openai'), 'openai');

  const ai = { protocol: 'openai' };
  assert.deepEqual(findAiEndpoint(ai, 'openai'), {
    name: 'Chat',
    type: 'openai',
    path: '/v1/chat/completions',
    method: 'POST',
  });
  assert.equal(findAiEndpoint(ai, 'anthropic'), null);
  assert.equal(findAiEndpoint({ endpoints: mixed }, 'anthropic')?.path, '/v1/messages');
});

test('自定义端点类型按路径优先、类型名兜底推导协议', () => {
  assertEndpointTypeNormalization();
  assertEndpointSemanticSelection();
});

function assertEndpointTypeNormalization() {
  // 四个内置名称大小写不敏感，统一为 new-api 的小写键名。
  for (const type of ['openai', 'openai-response', 'openai-response-compact', 'anthropic']) {
    assert.equal(normalizeAiEndpointType(type).value, type);
    assert.equal(normalizeAiEndpointType(type.toUpperCase()).value, type);
  }
  assert.equal(normalizeAiEndpointType(' DeepSeek ').value, 'DeepSeek');
  assert.ok(normalizeAiEndpointType('').error);
  assert.ok(normalizeAiEndpointType('bad type').error);
  assert.ok(normalizeAiEndpointType('a'.repeat(65)).error);

  // 路径后缀优先于类型名。
  assert.equal(
    aiEndpointSemantic({ type: 'deepseek', path: 'anthropic/v1/messages' }),
    'anthropic',
  );
  assert.equal(
    aiEndpointSemantic({ type: 'anthropic-proxy', path: '/v1/chat/completions' }),
    'openai',
  );
  assert.equal(aiEndpointSemantic({ type: 'router', path: '/v1/responses' }), 'openai-response');
  assert.equal(
    aiEndpointSemantic({ type: 'router', path: '/v1/responses/compact' }),
    'openai-response-compact',
  );
  assert.equal(
    aiEndpointSemantic({ type: 'router', path: '/v1/messages/count_tokens' }),
    'anthropic',
  );

  // 路径无法判断时按类型名关键词兜底。
  assert.equal(aiEndpointSemantic({ type: 'my-claude', path: '/proxy' }), 'anthropic');
  assert.equal(aiEndpointSemantic({ type: 'openai-router', path: '/proxy' }), 'openai');
  assert.equal(
    aiEndpointSemantic({ type: 'router-compact', path: '/proxy' }),
    'openai-response-compact',
  );
  assert.equal(aiEndpointSemantic({ type: 'gemini', path: '/v1beta/generateContent' }), null);

  // 自定义类型名恰好是原型属性时不能被误判为内置类型。
  assert.equal(aiEndpointInfo('constructor'), null);
  assert.equal(aiEndpointInfo('__proto__'), null);
  const anthropicInfo = aiEndpointInfo('anthropic');
  assert.ok(anthropicInfo);
  assert.equal(anthropicInfo.label, 'Anthropic Messages');
  assert.equal(aiEndpointSemantic({ type: 'constructor', path: '/v1/messages' }), 'anthropic');
  assert.equal(aiEndpointSemantic({ type: 'constructor', path: '/v1/unknown' }), null);
}

function assertEndpointSemanticSelection() {
  const custom = {
    endpoints: [
      { type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' },
      { type: 'router', path: '/v1/chat/completions', method: 'POST' },
    ],
  };
  assert.equal(aiEndpointProtocol(custom.endpoints), 'anthropic');
  assert.equal(findAiEndpoint(custom, 'anthropic').type, 'deepseek');
  assert.equal(findAiEndpoint(custom, 'openai').type, 'router');
  assert.equal(findAiEndpoint(custom, 'openai-response'), null);
  assert.equal(aiEndpointProtocol([{ type: 'router', path: '/v1/responses' }]), 'openai');

  // 精确类型优先于语义匹配：同时存在原生与自定义 Anthropic 端点时选原生。
  const both = {
    endpoints: [
      { type: 'deepseek', path: '/v1/messages', method: 'POST' },
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ],
  };
  assert.equal(findAiEndpoint(both, 'anthropic').type, 'anthropic');
}
