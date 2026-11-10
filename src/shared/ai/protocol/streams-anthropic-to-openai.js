import crypto from 'node:crypto';
import { mapAnthropicStopReasonToOpenAi } from './convert-response.js';
import { newCompletionId, newMessageId } from './shared.js';
import { sseEvent } from './sse.js';

export function buildOpenAiChunk(id, created, model, delta, finishReason = null, usage = null) {
  const chunk = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta,
        logprobs: null,
        finish_reason: finishReason,
      },
    ],
  };
  if (usage) chunk.usage = usage;
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

export function buildOpenAiUsage(id, created, model, usage) {
  return `data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [],
    usage,
  })}\n\n`;
}

function toolCallChunk(block, toolIndex) {
  return {
    tool_calls: [
      {
        index: toolIndex,
        id: String(block.id || `call_${crypto.randomUUID().replace(/-/g, '')}`),
        type: 'function',
        function: {
          name: String(block.name || ''),
          arguments: '',
        },
      },
    ],
  };
}

function textDeltaChunk(delta) {
  const text = String(delta.text || '');
  if (!text) return '';
  return text;
}

/** 把 Anthropic SSE 事件转换成 OpenAI Chat Completions chunk。 */
export class AnthropicToOpenAiStream {
  constructor({ model = '', includeUsage = false, created, requestId, inputTokens = 0 } = {}) {
    this.model = String(model || '');
    this.id = requestId || newCompletionId();
    this.created = Number.isFinite(Number(created))
      ? Number(created)
      : Math.floor(Date.now() / 1000);
    this.includeUsage = Boolean(includeUsage);
    this.started = false;
    this.finished = false;
    this.stopReason = null;
    this.hasToolCalls = false;
    this.toolBlocks = new Map();
    this.nextToolIndex = 0;
    this.inputTokens = Math.max(0, Number(inputTokens) || 0);
    this.outputTokens = 0;
    this.cacheReadTokens = 0;
    this.cacheCreationTokens = 0;
    this.outputChars = 0;
  }

  start() {
    if (this.started) return '';
    this.started = true;
    return buildOpenAiChunk(this.id, this.created, this.model, {
      role: 'assistant',
      content: '',
    });
  }

  chunk(delta, finishReason = null) {
    return buildOpenAiChunk(this.id, this.created, this.model, delta, finishReason);
  }

  captureUsage(usage) {
    if (!usage || typeof usage !== 'object') return;
    // 上游给出 input_tokens 时以实际值为准；没有给出时保留调用方的估算兜底。
    if (usage.input_tokens != null) {
      this.inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
    }
    this.cacheReadTokens = Math.max(
      this.cacheReadTokens,
      Number(usage.cache_read_input_tokens) || 0,
    );
    this.cacheCreationTokens = Math.max(
      this.cacheCreationTokens,
      Number(usage.cache_creation_input_tokens) || 0,
    );
    if (usage.output_tokens != null) {
      this.outputTokens = Math.max(this.outputTokens, Number(usage.output_tokens) || 0);
    }
  }

  usagePayload() {
    const prompt = this.inputTokens + this.cacheReadTokens + this.cacheCreationTokens;
    const completion = this.outputTokens || Math.ceil(this.outputChars / 4);
    const usage = {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
    };
    if (this.cacheReadTokens) {
      usage.prompt_tokens_details = { cached_tokens: this.cacheReadTokens };
    }
    return usage;
  }

  pushBlockStart(event) {
    const block = event.content_block;
    if (block?.type !== 'tool_use') return '';
    const blockIndex = Number(event.index) || 0;
    const toolIndex = this.nextToolIndex;
    this.nextToolIndex += 1;
    this.toolBlocks.set(blockIndex, { index: toolIndex });
    this.hasToolCalls = true;
    return this.start() + this.chunk(toolCallChunk(block, toolIndex));
  }

  pushBlockDelta(event) {
    const delta = event.delta || {};
    if (delta.type === 'text_delta') {
      const text = textDeltaChunk(delta);
      if (!text) return '';
      this.outputChars += text.length;
      return this.start() + this.chunk({ content: text });
    }
    if (delta.type === 'thinking_delta') {
      const thinking = String(delta.thinking || '');
      if (!thinking) return '';
      return this.start() + this.chunk({ reasoning_content: thinking });
    }
    if (delta.type === 'input_json_delta') {
      const entry = this.toolBlocks.get(Number(event.index));
      const partial = String(delta.partial_json || '');
      if (!entry || !partial) return '';
      return (
        this.start() +
        this.chunk({
          tool_calls: [{ index: entry.index, function: { arguments: partial } }],
        })
      );
    }
    return '';
  }

  /** 处理一条 Anthropic SSE 事件（已 JSON.parse 的对象）。 */
  pushEvent(event) {
    if (this.finished || !event || typeof event !== 'object') return '';
    switch (event.type) {
      case 'message_start':
        this.captureUsage(event.message?.usage);
        return '';
      case 'content_block_start':
        return this.pushBlockStart(event);
      case 'content_block_delta':
        return this.pushBlockDelta(event);
      case 'message_delta':
        if (event.delta?.stop_reason) this.stopReason = event.delta.stop_reason;
        this.captureUsage(event.usage);
        return '';
      case 'message_stop':
        return this.finish();
      case 'error':
        return this.error(event.error?.message || event.message || '上游流式响应返回错误');
      default:
        return '';
    }
  }

  finish() {
    if (this.finished) return '';
    this.finished = true;
    let out = this.start();
    out += this.chunk({}, mapAnthropicStopReasonToOpenAi(this.stopReason, this.hasToolCalls));
    if (this.includeUsage) {
      out += buildOpenAiUsage(this.id, this.created, this.model, this.usagePayload());
    }
    out += 'data: [DONE]\n\n';
    return out;
  }

  error(message) {
    if (this.finished) return '';
    this.finished = true;
    return `data: ${JSON.stringify({
      error: { message: String(message || '上游流式响应中断'), type: 'api_error' },
    })}\n\ndata: [DONE]\n\n`;
  }
}

/** 把非流式 OpenAI Chat Completions 响应合成为标准 SSE。 */
export function openAiCompletionToSse(data = {}, { includeUsage = false } = {}) {
  const id = data.id || newCompletionId();
  const created = Number.isFinite(Number(data.created))
    ? Number(data.created)
    : Math.floor(Date.now() / 1000);
  const model = String(data.model || '');
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  const message = choice?.message || {};
  let out = buildOpenAiChunk(id, created, model, { role: 'assistant', content: '' });
  const text = openAiPartsToText(message.content);
  if (text) out += buildOpenAiChunk(id, created, model, { content: text });
  if (message.reasoning_content) {
    out += buildOpenAiChunk(id, created, model, {
      reasoning_content: String(message.reasoning_content),
    });
  }
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  toolCalls.forEach((call, index) => {
    out += buildOpenAiChunk(id, created, model, {
      tool_calls: [
        {
          index,
          id: String(call.id || `call_${crypto.randomUUID().replace(/-/g, '')}`),
          type: 'function',
          function: {
            name: String(call.function?.name || ''),
            arguments: '',
          },
        },
      ],
    });
    const args = String(call.function?.arguments || '');
    if (args) {
      out += buildOpenAiChunk(id, created, model, {
        tool_calls: [{ index, function: { arguments: args } }],
      });
    }
  });
  out += buildOpenAiChunk(id, created, model, {}, choice?.finish_reason || 'stop');
  if (includeUsage && data.usage) {
    out += buildOpenAiUsage(id, created, model, data.usage);
  }
  out += 'data: [DONE]\n\n';
  return out;
}

function openAiPartsToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part?.type === 'text') return String(part.text || '');
      return '';
    })
    .filter(Boolean)
    .join('');
}

function messageStartSse(msg) {
  return sseEvent('message_start', {
    type: 'message_start',
    message: {
      id: msg.id || newMessageId(),
      type: 'message',
      role: 'assistant',
      model: msg.model || '',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: Number(msg.usage?.input_tokens) || 0,
        output_tokens: 0,
        cache_creation_input_tokens: Number(msg.usage?.cache_creation_input_tokens) || 0,
        cache_read_input_tokens: Number(msg.usage?.cache_read_input_tokens) || 0,
      },
    },
  });
}

function textBlockSse(block, index) {
  let out = sseEvent('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: { type: 'text', text: '' },
  });
  if (block.text) {
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'text_delta', text: String(block.text) },
    });
  }
  out += sseEvent('content_block_stop', { type: 'content_block_stop', index });
  return out;
}

function toolUseBlockSse(block, index) {
  let out = sseEvent('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: {
      type: 'tool_use',
      id: block.id || `toolu_${crypto.randomUUID().replace(/-/g, '')}`,
      name: block.name || '',
      input: {},
    },
  });
  out += sseEvent('content_block_delta', {
    type: 'content_block_delta',
    index,
    delta: {
      type: 'input_json_delta',
      partial_json: JSON.stringify(block.input ?? {}),
    },
  });
  out += sseEvent('content_block_stop', { type: 'content_block_stop', index });
  return out;
}

function thinkingBlockSse(block, index) {
  let out = sseEvent('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: { type: 'thinking', thinking: '', signature: '' },
  });
  if (block.thinking) {
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'thinking_delta', thinking: String(block.thinking) },
    });
  }
  // 官方流式规范要求签名在 content_block_stop 之前以 signature_delta 下发；
  // 缺少签名会让客户端回传被重建的 thinking 块时触发 400。
  if (typeof block.signature === 'string' && block.signature) {
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'signature_delta', signature: String(block.signature) },
    });
  }
  out += sseEvent('content_block_stop', { type: 'content_block_stop', index });
  return out;
}

function contentBlockSse(block, index) {
  if (block?.type === 'text') return textBlockSse(block, index);
  if (block?.type === 'tool_use') return toolUseBlockSse(block, index);
  if (block?.type === 'thinking') return thinkingBlockSse(block, index);
  let out = sseEvent('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: block,
  });
  out += sseEvent('content_block_stop', { type: 'content_block_stop', index });
  return out;
}

/** 把非流式的 Anthropic message 合成为标准 SSE，供客户端要求 stream 时使用。 */
export function anthropicMessageToSse(message) {
  const msg = message && typeof message === 'object' ? message : {};
  const content = Array.isArray(msg.content) ? msg.content : [];
  let out = messageStartSse(msg);
  content.forEach((block, index) => {
    out += contentBlockSse(block, index);
  });
  out += sseEvent('message_delta', {
    type: 'message_delta',
    delta: {
      stop_reason: msg.stop_reason || 'end_turn',
      stop_sequence: msg.stop_sequence ?? null,
    },
    usage: { output_tokens: Number(msg.usage?.output_tokens) || 0 },
  });
  out += sseEvent('message_stop', { type: 'message_stop' });
  return out;
}
