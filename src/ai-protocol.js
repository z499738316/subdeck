import crypto from 'node:crypto';

/*
 * Anthropic Messages <-> OpenAI Chat Completions 协议转换。
 *
 * Sub-Deck 的 AI 网关对客户端始终提供 Anthropic Messages 接口；上游资源
 * 可以是 Anthropic Messages，也可以是 OpenAI Chat Completions。这里只做
 * 纯函数转换，不访问网络，方便单元测试。
 */

const ANTHROPIC_DEFAULT_VERSION = '2023-06-01';

function trimTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

/**
 * 根据用户填写的 base URL 生成真实上游地址。
 * 支持 base 已包含 /v1、/messages 或 /chat/completions 的情况。
 */
export function buildAiEndpoint(baseUrl, protocol, endpoint = 'messages') {
  const url = new URL(String(baseUrl));
  const path = trimTrailingSlash(url.pathname || '');
  const lower = path.toLowerCase();

  if (protocol === 'openai') {
    if (endpoint === 'messages') {
      if (lower.endsWith('/chat/completions')) {
        url.pathname = path;
      } else if (lower.endsWith('/v1')) {
        url.pathname = `${path}/chat/completions`;
      } else {
        url.pathname = `${path}/v1/chat/completions`;
      }
    } else if (endpoint === 'models') {
      if (lower.endsWith('/chat/completions')) {
        url.pathname = `${path.slice(0, -'/chat/completions'.length)}/models`;
      } else if (lower.endsWith('/v1')) {
        url.pathname = `${path}/models`;
      } else {
        url.pathname = `${path}/v1/models`;
      }
    } else {
      throw new Error(`不支持的上游端点：${endpoint}`);
    }
    return url.toString();
  }

  if (endpoint === 'messages') {
    if (lower.endsWith('/messages')) {
      url.pathname = path;
    } else if (lower.endsWith('/v1')) {
      url.pathname = `${path}/messages`;
    } else {
      url.pathname = `${path}/v1/messages`;
    }
  } else if (endpoint === 'count_tokens') {
    if (lower.endsWith('/messages')) {
      url.pathname = `${path}/count_tokens`;
    } else if (lower.endsWith('/v1')) {
      url.pathname = `${path}/messages/count_tokens`;
    } else {
      url.pathname = `${path}/v1/messages/count_tokens`;
    }
  } else if (endpoint === 'models') {
    if (lower.endsWith('/v1/messages')) {
      url.pathname = `${path.slice(0, -'/v1/messages'.length)}/v1/models`;
    } else if (lower.endsWith('/messages')) {
      url.pathname = `${path.slice(0, -'/messages'.length)}/models`;
    } else if (lower.endsWith('/v1')) {
      url.pathname = `${path}/models`;
    } else {
      url.pathname = `${path}/v1/models`;
    }
  } else {
    throw new Error(`不支持的上游端点：${endpoint}`);
  }

  return url.toString();
}

export function defaultAnthropicVersion(value) {
  const version = String(value || '').trim();
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(version) ? version : ANTHROPIC_DEFAULT_VERSION;
}

/* ------------------------------------------------------------------ */
/* Anthropic -> OpenAI 请求                                            */
/* ------------------------------------------------------------------ */

function systemToText(system) {
  if (typeof system === 'string') return system;
  if (!Array.isArray(system)) return '';
  return system
    .map((block) => {
      if (typeof block === 'string') return block;
      if (block && block.type === 'text') return String(block.text || '');
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function imageBlockToOpenAi(block) {
  const source = block?.source;
  if (!source) return null;
  if (source.type === 'base64' && source.data) {
    const mediaType = source.media_type || 'image/png';
    return {
      type: 'image_url',
      image_url: { url: `data:${mediaType};base64,${source.data}` },
    };
  }
  if (source.type === 'url' && source.url) {
    return { type: 'image_url', image_url: { url: source.url } };
  }
  return null;
}

function toolResultText(block, pendingImages) {
  const content = block?.content;
  const parts = [];
  if (typeof content === 'string') {
    parts.push(content);
  } else if (Array.isArray(content)) {
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item?.type === 'text') {
        parts.push(String(item.text || ''));
      } else if (item?.type === 'image') {
        const image = imageBlockToOpenAi(item);
        if (image) pendingImages.push(image);
      }
    }
  }
  let text = parts.filter(Boolean).join('\n\n');
  if (block?.is_error) text = text ? `Error: ${text}` : 'Error';
  return text;
}

function userPartsToOpenAi(parts) {
  const hasImage = parts.some((part) => part.type === 'image_url');
  if (!hasImage) {
    return parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n\n');
  }
  return parts;
}

function assistantContentToOpenAi(content) {
  let text = '';
  const toolCalls = [];
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text') {
        text += String(block.text || '');
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: String(block.id || `call_${crypto.randomUUID().replace(/-/g, '')}`),
          type: 'function',
          function: {
            name: String(block.name || ''),
            arguments: JSON.stringify(block.input ?? {}),
          },
        });
      }
      // thinking / redacted_thinking 等块不下发给 OpenAI 上游。
    }
  }
  return { text, toolCalls };
}

function normalizeOpenAiTools(tools) {
  if (!Array.isArray(tools)) return [];
  const result = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue;
    if (typeof tool.name !== 'string' || !tool.name) continue;
    if (!tool.input_schema || typeof tool.input_schema !== 'object') {
      // Anthropic 服务端工具（如 web_search）没有 input_schema，无法映射。
      continue;
    }
    result.push({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : undefined,
        parameters: tool.input_schema,
      },
    });
  }
  return result;
}

function normalizeOpenAiToolChoice(choice) {
  if (!choice || typeof choice !== 'object') return undefined;
  if (choice.type === 'auto') return 'auto';
  if (choice.type === 'any') return 'required';
  if (choice.type === 'none') return 'none';
  if (choice.type === 'tool' && choice.name) {
    return { type: 'function', function: { name: choice.name } };
  }
  return undefined;
}

export function anthropicToOpenAiRequest(body = {}, model) {
  const messages = [];
  const system = systemToText(body.system);
  if (system) messages.push({ role: 'system', content: system });

  const sourceMessages = Array.isArray(body.messages) ? body.messages : [];
  for (const message of sourceMessages) {
    if (!message || typeof message !== 'object') continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';

    if (role === 'assistant') {
      const { text, toolCalls } = assistantContentToOpenAi(message.content);
      if (!text && !toolCalls.length) continue;
      const out = { role: 'assistant', content: toolCalls.length ? text || null : text };
      if (toolCalls.length) out.tool_calls = toolCalls;
      messages.push(out);
      continue;
    }

    if (typeof message.content === 'string') {
      if (message.content) messages.push({ role: 'user', content: message.content });
      continue;
    }
    if (!Array.isArray(message.content)) continue;

    const userParts = [];
    const toolMessages = [];
    for (const block of message.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text') {
        const text = String(block.text || '');
        if (text) userParts.push({ type: 'text', text });
      } else if (block.type === 'image') {
        const image = imageBlockToOpenAi(block);
        if (image) userParts.push(image);
      } else if (block.type === 'tool_result') {
        const images = [];
        const text = toolResultText(block, images);
        toolMessages.push({
          role: 'tool',
          tool_call_id: String(block.tool_use_id || ''),
          content: text,
        });
        userParts.push(...images);
      }
      // document / search_result 等块暂不下发。
    }
    messages.push(...toolMessages);
    if (userParts.length) {
      messages.push({
        role: 'user',
        content: userPartsToOpenAi(userParts),
      });
    }
  }

  const out = {
    model: String(model || body.model || ''),
    messages,
  };
  if (Number.isFinite(Number(body.max_tokens))) out.max_tokens = Number(body.max_tokens);
  if (Number.isFinite(Number(body.temperature))) out.temperature = Number(body.temperature);
  if (Number.isFinite(Number(body.top_p))) out.top_p = Number(body.top_p);
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) {
    out.stop = body.stop_sequences;
  }
  if (body.metadata?.user_id) out.user = String(body.metadata.user_id);

  const tools = normalizeOpenAiTools(body.tools);
  if (tools.length) {
    out.tools = tools;
    const choice = normalizeOpenAiToolChoice(body.tool_choice);
    if (choice !== undefined) out.tool_choice = choice;
    if (body.tool_choice?.disable_parallel_tool_use === true) {
      out.parallel_tool_calls = false;
    }
  }

  if (body.stream === true) out.stream = true;
  return out;
}

/* ------------------------------------------------------------------ */
/* OpenAI -> Anthropic 响应                                            */
/* ------------------------------------------------------------------ */

export function mapStopReason(reason) {
  switch (reason) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'refusal';
    case 'error':
      return 'end_turn';
    default:
      return reason ? 'end_turn' : null;
  }
}

function newMessageId() {
  return `msg_${crypto.randomUUID().replace(/-/g, '')}`;
}

function parseToolInput(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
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

function usageToAnthropic(usage, fallbackOutput = 0) {
  const prompt = Math.max(0, Number(usage?.prompt_tokens) || 0);
  const cached = Math.max(
    0,
    Number(usage?.prompt_tokens_details?.cached_tokens) ||
      Number(usage?.cached_tokens) ||
      0
  );
  return {
    input_tokens: Math.max(0, prompt - cached),
    output_tokens: Math.max(0, Number(usage?.completion_tokens) || fallbackOutput),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
  };
}

export function openAiResponseToAnthropic(data = {}, { model } = {}) {
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  const message = choice?.message || {};
  const content = [];
  const text = openAiPartsToText(message.content);
  if (text) content.push({ type: 'text', text });

  const toolCalls = [];
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      if (!call) continue;
      toolCalls.push({
        type: 'tool_use',
        id: String(call.id || `toolu_${crypto.randomUUID().replace(/-/g, '')}`),
        name: String(call.function?.name || ''),
        input: parseToolInput(call.function?.arguments),
      });
    }
  } else if (message.function_call) {
    toolCalls.push({
      type: 'tool_use',
      id: String(message.function_call.id || `toolu_${crypto.randomUUID().replace(/-/g, '')}`),
      name: String(message.function_call.name || ''),
      input: parseToolInput(message.function_call.arguments),
    });
  }
  content.push(...toolCalls);

  const refusal = typeof message.refusal === 'string' ? message.refusal : '';
  if (!content.length && refusal) content.push({ type: 'text', text: refusal });

  return {
    id: newMessageId(),
    type: 'message',
    role: 'assistant',
    model: String(data.model || model || ''),
    content,
    stop_reason:
      mapStopReason(choice?.finish_reason) || (toolCalls.length ? 'tool_use' : 'end_turn'),
    stop_sequence: null,
    usage: usageToAnthropic(data.usage),
  };
}

/* ------------------------------------------------------------------ */
/* OpenAI SSE -> Anthropic SSE                                         */
/* ------------------------------------------------------------------ */

export function sseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * 解析 OpenAI 风格的 SSE 流，逐条返回 data 字符串。
 * 同时兼容 Anthropic 上游（网关直接透传时会走另一条路径）。
 */
export async function* readSseEvents(stream) {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) {
          if (data.trim() === '[DONE]') return;
          yield data;
        }
        index = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, '\n').trim();
    if (buffer) {
      const data = buffer
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data && data.trim() !== '[DONE]') yield data;
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
}

/**
 * 逐块读取 SSE，返回不包含结尾空行的原始事件块。
 * 用于 Anthropic 透传路径：需要保持原样转发，只对 error 事件按块脱敏。
 */
export async function* readSseRawBlocks(stream) {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (block.trim()) yield block;
        index = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, '\n');
    if (buffer.trim()) yield buffer;
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
}

export function estimateTextTokens(text) {
  const value = String(text || '');
  if (!value) return 0;
  let nonAscii = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) nonAscii += 1;
  }
  const ascii = value.length - nonAscii;
  return Math.ceil(ascii / 4 + nonAscii);
}

/** 本地估算输入 token；上游是 OpenAI 时无法使用 Anthropic count_tokens。 */
export function estimateAnthropicTokens(body = {}) {
  let total = 0;
  total += estimateTextTokens(systemToText(body.system));
  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      if (typeof message?.content === 'string') {
        total += estimateTextTokens(message.content);
      } else if (Array.isArray(message?.content)) {
        for (const block of message.content) {
          if (block?.type === 'text') total += estimateTextTokens(block.text);
          else if (block?.type === 'tool_result') {
            if (typeof block.content === 'string') total += estimateTextTokens(block.content);
            else if (Array.isArray(block.content)) {
              for (const part of block.content) {
                if (part?.type === 'text') total += estimateTextTokens(part.text);
              }
            }
          } else if (block?.type === 'tool_use') {
            total += estimateTextTokens(JSON.stringify(block.input ?? {}));
          }
        }
      }
    }
  }
  if (Array.isArray(body.tools)) {
    total += estimateTextTokens(JSON.stringify(body.tools));
  }
  return Math.max(1, total + 16);
}

export class OpenAiToAnthropicStream {
  constructor({ model, requestId, inputTokens = 0 } = {}) {
    this.model = String(model || '');
    this.requestId = requestId || newMessageId();
    this.inputTokens = Math.max(0, Number(inputTokens) || 0);
    this.started = false;
    this.finished = false;
    this.nextBlockIndex = 0;
    this.textBlockIndex = null;
    this.textBlockOpen = false;
    this.outputChars = 0;
    this.toolCalls = new Map();
    this.stopReason = null;
    this.usage = null;
  }

  start() {
    if (this.started) return '';
    this.started = true;
    return sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: this.requestId,
        type: 'message',
        role: 'assistant',
        model: this.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: this.inputTokens,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
  }

  openText() {
    if (this.textBlockOpen) return '';
    this.textBlockOpen = true;
    this.textBlockIndex = this.nextBlockIndex;
    this.nextBlockIndex += 1;
    return sseEvent('content_block_start', {
      type: 'content_block_start',
      index: this.textBlockIndex,
      content_block: { type: 'text', text: '' },
    });
  }

  pushText(text) {
    const value = String(text || '');
    if (!value) return '';
    let out = this.start();
    out += this.openText();
    this.outputChars += value.length;
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: this.textBlockIndex,
      delta: { type: 'text_delta', text: value },
    });
    return out;
  }

  /** 处理一条 OpenAI Chat Completions chunk（已 JSON.parse 的对象）。 */
  pushChunk(chunk) {
    if (this.finished || !chunk || typeof chunk !== 'object') return '';
    // 部分兼容服务会在 200 的 SSE 流里推送 error 对象。
    if (chunk.error) {
      const message =
        typeof chunk.error === 'string'
          ? chunk.error
          : chunk.error.message || '上游流式响应返回错误';
      return this.error(String(message));
    }
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (chunk.usage) this.usage = chunk.usage;

    let out = this.start();
    const delta = choice?.delta || {};
    if (typeof delta.content === 'string' && delta.content) {
      out += this.pushText(delta.content);
    } else if (Array.isArray(delta.content)) {
      const text = openAiPartsToText(delta.content);
      if (text) out += this.pushText(text);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        if (!call) continue;
        const index = Number.isInteger(call.index) ? call.index : 0;
        let entry = this.toolCalls.get(index);
        if (!entry) {
          entry = { id: '', name: '', arguments: '' };
          this.toolCalls.set(index, entry);
        }
        if (call.id) entry.id = String(call.id);
        if (call.function?.name) entry.name += String(call.function.name);
        if (call.function?.arguments) entry.arguments += String(call.function.arguments);
      }
    }
    if (choice?.finish_reason) this.stopReason = mapStopReason(choice.finish_reason);
    return out;
  }

  finish() {
    if (this.finished) return '';
    this.finished = true;
    let out = this.start();
    if (this.textBlockOpen) {
      out += sseEvent('content_block_stop', {
        type: 'content_block_stop',
        index: this.textBlockIndex,
      });
      this.textBlockOpen = false;
    }

    const calls = [...this.toolCalls.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, call] of calls) {
      const index = this.nextBlockIndex;
      this.nextBlockIndex += 1;
      out += sseEvent('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: {
          type: 'tool_use',
          id: call.id || `toolu_${crypto.randomUUID().replace(/-/g, '')}`,
          name: call.name || '',
          input: {},
        },
      });
      if (call.arguments) {
        out += sseEvent('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: call.arguments },
        });
      }
      out += sseEvent('content_block_stop', {
        type: 'content_block_stop',
        index,
      });
    }

    const usage = usageToAnthropic(
      this.usage,
      Math.max(1, Math.ceil(this.outputChars / 4))
    );
    if (!this.stopReason) this.stopReason = calls.length ? 'tool_use' : 'end_turn';
    out += sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: this.stopReason, stop_sequence: null },
      usage: {
        output_tokens: usage.output_tokens,
        cache_read_input_tokens: usage.cache_read_input_tokens,
      },
    });
    out += sseEvent('message_stop', { type: 'message_stop' });
    return out;
  }

  error(message, type = 'api_error') {
    if (this.finished) return '';
    this.finished = true;
    return sseEvent('error', {
      type: 'error',
      error: {
        type,
        message: String(message || '上游流式响应中断'),
      },
    });
  }
}

/** 把非流式的 Anthropic message 合成为标准 SSE，供客户端要求 stream 时使用。 */
export function anthropicMessageToSse(message) {
  const msg = message && typeof message === 'object' ? message : {};
  const content = Array.isArray(msg.content) ? msg.content : [];
  let out = sseEvent('message_start', {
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

  content.forEach((block, index) => {
    if (block?.type === 'text') {
      out += sseEvent('content_block_start', {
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
    } else if (block?.type === 'tool_use') {
      out += sseEvent('content_block_start', {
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
    } else if (block?.type === 'thinking') {
      out += sseEvent('content_block_start', {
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
    } else {
      out += sseEvent('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: block,
      });
      out += sseEvent('content_block_stop', { type: 'content_block_stop', index });
    }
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
