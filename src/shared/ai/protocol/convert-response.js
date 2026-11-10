import crypto from 'node:crypto';
import { newCompletionId, newMessageId } from './shared.js';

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
    Number(usage?.prompt_tokens_details?.cached_tokens) || Number(usage?.cached_tokens) || 0,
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

export function mapAnthropicStopReasonToOpenAi(stopReason, hasToolCalls = false) {
  switch (stopReason) {
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'content_filter';
    case 'end_turn':
    case 'stop_sequence':
    case 'pause_turn':
      return 'stop';
    default:
      return hasToolCalls ? 'tool_calls' : 'stop';
  }
}

function anthropicUsageToOpenAi(usage) {
  const input = Math.max(0, Number(usage?.input_tokens) || 0);
  const cacheRead = Math.max(0, Number(usage?.cache_read_input_tokens) || 0);
  const cacheCreation = Math.max(0, Number(usage?.cache_creation_input_tokens) || 0);
  const prompt = input + cacheRead + cacheCreation;
  const completion = Math.max(0, Number(usage?.output_tokens) || 0);
  const out = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
  };
  if (cacheRead) out.prompt_tokens_details = { cached_tokens: cacheRead };
  return out;
}

/** 把 Anthropic Messages 响应转换成 OpenAI Chat Completions 响应。 */
export function anthropicResponseToOpenAi(data = {}, { model, created } = {}) {
  const content = Array.isArray(data.content) ? data.content : [];
  let text = '';
  let reasoning = '';
  const toolCalls = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      text += String(block.text || '');
    } else if (block.type === 'thinking') {
      reasoning += String(block.thinking || '');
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
  }
  const message = {
    role: 'assistant',
    content: text || (toolCalls.length ? null : ''),
  };
  if (toolCalls.length) message.tool_calls = toolCalls;
  if (reasoning) message.reasoning_content = reasoning;

  return {
    id: newCompletionId(),
    object: 'chat.completion',
    created: Number.isFinite(Number(created)) ? Number(created) : Math.floor(Date.now() / 1000),
    model: String(data.model || model || ''),
    choices: [
      {
        index: 0,
        message,
        logprobs: null,
        finish_reason: mapAnthropicStopReasonToOpenAi(data.stop_reason, toolCalls.length > 0),
      },
    ],
    usage: anthropicUsageToOpenAi(data.usage),
  };
}
