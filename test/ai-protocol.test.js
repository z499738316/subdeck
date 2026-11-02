import assert from 'node:assert/strict';
import test from 'node:test';

const {
  anthropicToOpenAiRequest,
  anthropicMessageToSse,
  buildAiEndpoint,
  estimateAnthropicTokens,
  openAiResponseToAnthropic,
  OpenAiToAnthropicStream,
  readSseEvents,
  readSseRawBlocks,
} = await import('../src/ai-protocol.js');

function parseSse(text) {
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
      const data = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      return { event, data: JSON.parse(data) };
    });
}

test('buildAiEndpoint 兼容 base URL 的多种写法', () => {
  assert.equal(
    buildAiEndpoint('https://api.anthropic.com', 'anthropic', 'messages'),
    'https://api.anthropic.com/v1/messages'
  );
  assert.equal(
    buildAiEndpoint('https://api.anthropic.com/v1/', 'anthropic', 'messages'),
    'https://api.anthropic.com/v1/messages'
  );
  assert.equal(
    buildAiEndpoint('https://proxy.example/v1/messages', 'anthropic', 'messages'),
    'https://proxy.example/v1/messages'
  );
  assert.equal(
    buildAiEndpoint('https://proxy.example/v1/messages', 'anthropic', 'count_tokens'),
    'https://proxy.example/v1/messages/count_tokens'
  );
  assert.equal(
    buildAiEndpoint('https://api.openai.com/v1', 'openai', 'messages'),
    'https://api.openai.com/v1/chat/completions'
  );
  assert.equal(
    buildAiEndpoint('https://api.openai.com/v1/chat/completions', 'openai', 'messages'),
    'https://api.openai.com/v1/chat/completions'
  );
  assert.equal(
    buildAiEndpoint('https://api.openai.com/v1/chat/completions', 'openai', 'models'),
    'https://api.openai.com/v1/models'
  );
  assert.equal(
    buildAiEndpoint(
      'https://azure.example/openai/deployments/demo/chat/completions?api-version=2024-10-21',
      'openai',
      'messages'
    ),
    'https://azure.example/openai/deployments/demo/chat/completions?api-version=2024-10-21'
  );
});

test('anthropicToOpenAiRequest 转换 system、工具调用与工具结果', () => {
  const request = anthropicToOpenAiRequest(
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
    'upstream-model'
  );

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
  assert.equal(request.tools[0].function.name, 'weather');
  assert.equal(request.tool_choice, 'auto');
  assert.equal(request.max_tokens, 1024);
  assert.deepEqual(request.stop, ['END']);
  assert.equal(request.user, 'user-1');
});

test('anthropicToOpenAiRequest 转换图片与错误工具结果', () => {
  const request = anthropicToOpenAiRequest({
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
  });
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
    { model: 'fallback-model' }
  );

  assert.match(message.id, /^msg_/);
  assert.equal(message.type, 'message');
  assert.equal(message.role, 'assistant');
  assert.equal(message.model, 'upstream-model');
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

  const events = parseSse(output);
  assert.equal(events[0].event, 'message_start');
  assert.equal(events[0].data.message.usage.input_tokens, 42);
  assert.ok(events.some((item) => item.event === 'content_block_delta' && item.data.delta.type === 'text_delta'));
  const toolStart = events.find(
    (item) => item.event === 'content_block_start' && item.data.content_block.type === 'tool_use'
  );
  assert.ok(toolStart);
  assert.equal(toolStart.data.content_block.id, 'call_9');
  assert.equal(toolStart.data.content_block.name, 'search');
  const toolDelta = events.find(
    (item) => item.event === 'content_block_delta' && item.data.delta.type === 'input_json_delta'
  );
  assert.equal(toolDelta.data.delta.partial_json, '{"q":"hello"}');
  const delta = events.find((item) => item.event === 'message_delta');
  assert.equal(delta.data.delta.stop_reason, 'tool_use');
  assert.equal(delta.data.usage.output_tokens, 20);
  assert.equal(events[events.length - 1].event, 'message_stop');
});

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
  assert.equal(events.find((item) => item.event === 'content_block_delta').data.delta.text, 'hi');
  const toolDelta = events.find(
    (item) => item.data?.delta?.type === 'input_json_delta'
  );
  assert.deepEqual(JSON.parse(toolDelta.data.delta.partial_json), { a: 1 });
  assert.equal(events.find((item) => item.event === 'message_delta').data.delta.stop_reason, 'tool_use');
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
    })
  );

  const signatureDeltas = events.filter(
    (item) => item.data?.delta?.type === 'signature_delta'
  );
  assert.equal(signatureDeltas.length, 1);
  assert.equal(signatureDeltas[0].data.index, 0);
  assert.equal(signatureDeltas[0].data.delta.signature, 'SIGNATURE-ABC');

  const signatureIndex = events.indexOf(signatureDeltas[0]);
  const thinkingDeltaIndex = events.findIndex(
    (item) => item.data?.delta?.type === 'thinking_delta' && item.data.index === 0
  );
  const stopIndex = events.findIndex(
    (item) => item.event === 'content_block_stop' && item.data.index === 0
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
    })
  );

  const signatureDeltas = events.filter(
    (item) => item.data?.delta?.type === 'signature_delta'
  );
  assert.equal(signatureDeltas.length, 1);
  assert.equal(signatureDeltas[0].data.index, 0);
  assert.equal(signatureDeltas[0].data.delta.signature, 'SIGNATURE-EMPTY');
  assert.equal(
    events.filter((item) => item.data?.delta?.type === 'thinking_delta').length,
    0
  );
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
    })
  );
  assert.equal(
    events.filter((item) => item.data?.delta?.type === 'signature_delta').length,
    0
  );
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
  const events = [];
  for await (const data of readSseEvents(stream)) events.push(data);
  assert.equal(events.length, 2);
  assert.deepEqual(JSON.parse(events[0]).choices[0].delta.content, 'a');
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
