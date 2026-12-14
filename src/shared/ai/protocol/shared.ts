import crypto from 'node:crypto';
import type { AiOpenAiUsage, AiTokenUsage } from '../../../types/ai.js';

/** 把 Anthropic system 字段归一为文本；数组只取 text 块。 */
export function systemToText(system: unknown): string {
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

/**
 * 工具参数解析（S6-Opt-5 D10 单副本）：对象原样返回，字符串按 JSON 对象解析，失败返回 {}。
 */
export function parseToolInput(value: unknown): unknown {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** OpenAI content 数组 → 文本（只取 text 块；S6-Opt-5 D10 单副本）。 */
export function openAiPartsToText(content: unknown): string {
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

/** OpenAI usage → Anthropic usage（S6-Opt-5 D10 单副本；cached 从 prompt 中扣除）。 */
export function usageToAnthropic(
  usage: AiOpenAiUsage | null | undefined,
  fallbackOutput = 0,
): AiTokenUsage {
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

export function newMessageId(): string {
  return `msg_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function newCompletionId(): string {
  return `chatcmpl-${crypto.randomUUID().replace(/-/g, '')}`;
}
