import type { AiAnthropicRequest } from '../../../types/ai.js';
import { systemToText } from './shared.js';

export function estimateTextTokens(text: unknown): number {
  const value = String(text || '');
  if (!value) return 0;
  let nonAscii = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) nonAscii += 1;
  }
  const ascii = value.length - nonAscii;
  return Math.ceil(ascii / 4 + nonAscii);
}

function estimateContentTokens(content: unknown): number {
  let total = 0;
  if (typeof content === 'string') {
    total += estimateTextTokens(content);
  } else if (Array.isArray(content)) {
    for (const block of content) {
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
  return total;
}

/** 本地估算输入 token；上游是 OpenAI 时无法使用 Anthropic count_tokens。 */
export function estimateAnthropicTokens(body: AiAnthropicRequest = {}): number {
  let total = 0;
  total += estimateTextTokens(systemToText(body.system));
  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      total += estimateContentTokens(message?.content);
    }
  }
  if (Array.isArray(body.tools)) {
    total += estimateTextTokens(JSON.stringify(body.tools));
  }
  return Math.max(1, total + 16);
}
