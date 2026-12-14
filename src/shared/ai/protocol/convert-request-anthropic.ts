import crypto from 'node:crypto';
import type {
  AiAnthropicMessage,
  AiAnthropicRequest,
  AiAnthropicToolChoice,
  AiContentBlock,
  AiOpenAiMessage,
  AiOpenAiPart,
  AiOpenAiRequest,
  AiOpenAiToolCall,
  AiOpenAiToolDef,
} from '../../../types/ai.js';
import { systemToText } from './shared.js';

function imageBlockToOpenAi(block: AiContentBlock): AiOpenAiPart | null {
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

function toolResultText(block: AiContentBlock, pendingImages: AiOpenAiPart[]): string {
  const content = block?.content;
  const parts: string[] = [];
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

function userPartsToOpenAi(parts: AiOpenAiPart[]): string | AiOpenAiPart[] {
  const hasImage = parts.some((part) => part.type === 'image_url');
  if (!hasImage) {
    return parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n\n');
  }
  return parts;
}

function assistantContentToOpenAi(content: unknown): {
  text: string;
  toolCalls: AiOpenAiToolCall[];
} {
  let text = '';
  const toolCalls: AiOpenAiToolCall[] = [];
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

function normalizeOpenAiTools(tools: unknown): AiOpenAiToolDef[] {
  if (!Array.isArray(tools)) return [];
  const result: AiOpenAiToolDef[] = [];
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

type OpenAiToolChoiceMapping =
  'auto' | 'required' | 'none' | { type: 'function'; function: { name: unknown } };

function normalizeOpenAiToolChoice(
  choice: AiAnthropicToolChoice | null | undefined,
): OpenAiToolChoiceMapping | undefined {
  if (!choice || typeof choice !== 'object') return undefined;
  if (choice.type === 'auto') return 'auto';
  if (choice.type === 'any') return 'required';
  if (choice.type === 'none') return 'none';
  if (choice.type === 'tool' && choice.name) {
    return { type: 'function', function: { name: choice.name } };
  }
  return undefined;
}

function userMessageToOpenAi(message: AiOpenAiMessage): AiOpenAiMessage[] {
  if (typeof message.content === 'string') {
    return message.content ? [{ role: 'user', content: message.content }] : [];
  }
  if (!Array.isArray(message.content)) return [];

  const userParts: AiOpenAiPart[] = [];
  const toolMessages: AiOpenAiMessage[] = [];
  for (const block of message.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      const text = String(block.text || '');
      if (text) userParts.push({ type: 'text', text });
    } else if (block.type === 'image') {
      const image = imageBlockToOpenAi(block);
      if (image) userParts.push(image);
    } else if (block.type === 'tool_result') {
      const images: AiOpenAiPart[] = [];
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
  const messages: AiOpenAiMessage[] = [...toolMessages];
  if (userParts.length) {
    messages.push({ role: 'user', content: userPartsToOpenAi(userParts) });
  }
  return messages;
}

function anthropicMessagesToOpenAi(sourceMessages: AiAnthropicMessage[]): AiOpenAiMessage[] {
  const messages: AiOpenAiMessage[] = [];
  for (const message of sourceMessages) {
    if (!message || typeof message !== 'object') continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';

    if (role === 'assistant') {
      const { text, toolCalls } = assistantContentToOpenAi(message.content);
      if (!text && !toolCalls.length) continue;
      const out: AiOpenAiMessage = {
        role: 'assistant',
        content: toolCalls.length ? text || null : text,
      };
      if (toolCalls.length) out.tool_calls = toolCalls;
      messages.push(out);
      continue;
    }

    messages.push(...userMessageToOpenAi(message));
  }
  return messages;
}

function anthropicRequestOptions(body: AiAnthropicRequest): AiOpenAiRequest {
  const out: AiOpenAiRequest = {};
  if (Number.isFinite(Number(body.max_tokens))) out.max_tokens = Number(body.max_tokens);
  if (Number.isFinite(Number(body.temperature))) out.temperature = Number(body.temperature);
  if (Number.isFinite(Number(body.top_p))) out.top_p = Number(body.top_p);
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) {
    out.stop = body.stop_sequences;
  }
  if (body.metadata?.user_id) out.user = String(body.metadata.user_id);
  return out;
}

export function anthropicToOpenAiRequest(
  body: AiAnthropicRequest = {},
  model: unknown,
): AiOpenAiRequest {
  const messages: AiOpenAiMessage[] = [];
  const system = systemToText(body.system);
  if (system) messages.push({ role: 'system', content: system });

  const sourceMessages = Array.isArray(body.messages) ? body.messages : [];
  messages.push(...anthropicMessagesToOpenAi(sourceMessages));

  const out: AiOpenAiRequest = {
    model: String(model || body.model || ''),
    messages,
    ...anthropicRequestOptions(body),
  };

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
