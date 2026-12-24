import crypto from 'node:crypto';
import type {
  AiOpenAiChoice,
  AiOpenAiChunk,
  AiOpenAiMessage,
  AiOpenAiUsage,
} from '../../../types/ai.js';
import { hasMeaningfulUpstreamError, sseEvent } from './sse.js';
import { mapStopReason } from './convert-response.js';
import { newMessageId, openAiPartsToText, usageToAnthropic } from './shared.js';

export class OpenAiToAnthropicStream {
  declare model: string;
  declare requestId: string;
  declare inputTokens: number;
  declare started: boolean;
  declare finished: boolean;
  declare nextBlockIndex: number;
  declare textBlockIndex: number | null;
  declare textBlockOpen: boolean;
  declare thinkingBlockIndex: number | null;
  declare thinkingBlockOpen: boolean;
  declare outputChars: number;
  declare toolCalls: Map<number, { id: string; name: string; arguments: string }>;
  declare stopReason: unknown;
  declare usage: AiOpenAiUsage | null;

  constructor({
    model,
    requestId,
    inputTokens = 0,
  }: {
    model?: unknown;
    requestId?: string;
    inputTokens?: unknown;
  } = {}) {
    this.model = String(model || '');
    this.requestId = requestId || newMessageId();
    this.inputTokens = Math.max(0, Number(inputTokens) || 0);
    this.started = false;
    this.finished = false;
    this.nextBlockIndex = 0;
    this.textBlockIndex = null;
    this.textBlockOpen = false;
    this.thinkingBlockIndex = null;
    this.thinkingBlockOpen = false;
    this.outputChars = 0;
    this.toolCalls = new Map();
    this.stopReason = null;
    this.usage = null;
  }

  start(): string {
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

  /** 关闭已打开的 thinking 块（发 content_block_stop）；未打开时返回空串。 */
  closeThinking(): string {
    if (!this.thinkingBlockOpen) return '';
    this.thinkingBlockOpen = false;
    return sseEvent('content_block_stop', {
      type: 'content_block_stop',
      index: this.thinkingBlockIndex,
    });
  }

  openText(): string {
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

  pushText(text: unknown): string {
    const value = String(text || '');
    if (!value) return '';
    let out = this.start();
    // thinking 块先闭合，保证同一时间只开一个块且 thinking 位于正文之前。
    out += this.closeThinking();
    out += this.openText();
    this.outputChars += value.length;
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: this.textBlockIndex,
      delta: { type: 'text_delta', text: value },
    });
    return out;
  }

  /** A29：上游 reasoning_content 增量 → Anthropic thinking 块（无签名，正文/工具块之前）。 */
  pushThinking(text: unknown): string {
    const value = String(text || '');
    if (!value) return '';
    let out = this.start();
    if (!this.thinkingBlockOpen) {
      this.thinkingBlockOpen = true;
      this.thinkingBlockIndex = this.nextBlockIndex;
      this.nextBlockIndex += 1;
      out += sseEvent('content_block_start', {
        type: 'content_block_start',
        index: this.thinkingBlockIndex,
        content_block: { type: 'thinking', thinking: '' },
      });
    }
    out += sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: this.thinkingBlockIndex,
      delta: { type: 'thinking_delta', thinking: value },
    });
    return out;
  }

  /** 处理一条 OpenAI Chat Completions chunk（已 JSON.parse 的对象）。 */
  pushChunk(chunk: AiOpenAiChunk): string {
    if (this.finished || !chunk || typeof chunk !== 'object') return '';
    // 部分兼容服务会在 200 的 SSE 流里推送 error 对象；
    // error:{} / {code:0} 等占位值不能中断正常流。
    if (hasMeaningfulUpstreamError(chunk.error)) {
      const errorValue = chunk.error;
      const message =
        typeof errorValue === 'string' ? errorValue : errorValue?.message || '上游流式响应返回错误';
      return this.error(String(message));
    }
    const choice: AiOpenAiChoice | null = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
    if (chunk.usage) this.usage = chunk.usage;

    let out = this.start();
    const delta: AiOpenAiMessage = choice?.delta || {};
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      out += this.pushThinking(delta.reasoning_content);
    }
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

  finish(): string {
    if (this.finished) return '';
    this.finished = true;
    let out = this.start();
    if (this.thinkingBlockOpen) {
      out += sseEvent('content_block_stop', {
        type: 'content_block_stop',
        index: this.thinkingBlockIndex,
      });
      this.thinkingBlockOpen = false;
    }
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

    const usage = usageToAnthropic(this.usage, Math.max(1, Math.ceil(this.outputChars / 4)));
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

  error(message: unknown, type: string = 'api_error'): string {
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
