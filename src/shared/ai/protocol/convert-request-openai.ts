import type {
  AiAnthropicMessage,
  AiAnthropicRequest,
  AiAnthropicToolChoice,
  AiAnthropicToolDef,
  AiContentBlock,
  AiOpenAiMessage,
  AiOpenAiPart,
  AiOpenAiRequest,
  AiOpenAiToolChoiceBody,
} from '../../../types/ai.js';
import { parseToolInput } from './shared.js';

interface LegacyToolIds {
  next: (name: unknown) => string;
  take: (name: unknown) => string;
}

function openAiContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part?.type === 'text' || part?.type === 'input_text') {
        return String(part.text || '');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function openAiImageToAnthropic(part: AiOpenAiPart): AiContentBlock | null {
  const raw = part?.image_url?.url ?? part?.image_url ?? part?.url;
  const url = typeof raw === 'string' ? raw.trim() : '';
  if (!url) return null;
  const dataUri = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url);
  if (dataUri) {
    return {
      type: 'image',
      source: { type: 'base64', media_type: dataUri[1], data: dataUri[2] },
    };
  }
  return { type: 'image', source: { type: 'url', url } };
}

function openAiPartsToAnthropic(content: unknown): AiContentBlock[] {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts: AiContentBlock[] = [];
  for (const part of content) {
    if (typeof part === 'string') {
      if (part) parts.push({ type: 'text', text: part });
      continue;
    }
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' || part.type === 'input_text') {
      const text = String(part.text || '');
      if (text) parts.push({ type: 'text', text });
    } else if (part.type === 'image_url' || part.type === 'input_image') {
      const image = openAiImageToAnthropic(part);
      if (image) parts.push(image);
    }
    // audio / file 等块暂不下发。
  }
  return parts;
}

function openAiToolsToAnthropic(tools: unknown): AiAnthropicToolDef[] {
  if (!Array.isArray(tools)) return [];
  const result: AiAnthropicToolDef[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') continue;
    if (tool.type && tool.type !== 'function') continue;
    const fn = tool.function && typeof tool.function === 'object' ? tool.function : tool;
    const name = typeof fn.name === 'string' ? fn.name.trim() : '';
    if (!name) continue;
    result.push({
      name,
      description: typeof fn.description === 'string' ? fn.description : undefined,
      input_schema:
        fn.parameters && typeof fn.parameters === 'object'
          ? fn.parameters
          : { type: 'object', properties: {} },
    });
  }
  return result;
}

function openAiToolChoiceToAnthropic(
  choice: AiOpenAiToolChoiceBody | string | null | undefined,
  parallelToolCalls: unknown,
): AiAnthropicToolChoice | null {
  let out: AiAnthropicToolChoice | null = null;
  if (choice === 'auto') {
    out = { type: 'auto' };
  } else if (choice === 'required') {
    out = { type: 'any' };
  } else if (choice && typeof choice === 'object') {
    const name = choice.function?.name || choice.name;
    if (name) out = { type: 'tool', name: String(name) };
  }
  // OpenAI 省略 tool_choice 时默认 auto；parallel_tool_calls=false 需要显式
  // 转成 Anthropic 的 disable_parallel_tool_use，否则约束会被丢弃。
  if (!out && parallelToolCalls === false) out = { type: 'auto' };
  if (out && parallelToolCalls === false) out.disable_parallel_tool_use = true;
  return out;
}

function openAiSystemInstruction(body: AiOpenAiRequest): string {
  const format = body?.response_format;
  if (!format || typeof format !== 'object') return '';
  if (format.type === 'json_object') {
    return 'Respond with a single valid JSON object only, without markdown fences.';
  }
  if (format.type === 'json_schema' && format.json_schema?.schema) {
    const schema = JSON.stringify(format.json_schema.schema).slice(0, 8000);
    return `Respond with JSON that conforms to this JSON Schema, without markdown fences: ${schema}`;
  }
  return '';
}

function createLegacyToolIds(): LegacyToolIds {
  let counter = 0;
  const ids = new Map<string, string[]>();
  // 旧版 functions 协议没有 call id：tool_use 生成确定性 id，
  // 后续 role=function 的消息按函数名取回同一个 id。
  const next = (name: unknown): string => {
    counter += 1;
    const safe =
      String(name)
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .slice(0, 40) || 'tool';
    const id = `toolu_legacy_${safe}_${counter}`;
    const queue = ids.get(String(name)) || [];
    queue.push(id);
    ids.set(String(name), queue);
    return id;
  };
  const take = (name: unknown): string => {
    const queue = ids.get(String(name));
    return queue?.length ? (queue.shift() ?? '') : '';
  };
  return { next, take };
}

function openAiToolResultBlock(message: AiOpenAiMessage, legacy: LegacyToolIds): AiContentBlock {
  const legacyName = String(message.name || '');
  const toolUseId = message.tool_call_id
    ? String(message.tool_call_id)
    : message.role === 'function'
      ? legacy.take(legacyName) || legacyName
      : legacyName;
  return {
    type: 'tool_result',
    tool_use_id: toolUseId,
    content: openAiContentText(message.content),
  };
}

function openAiAssistantBlocks(message: AiOpenAiMessage, legacy: LegacyToolIds): AiContentBlock[] {
  const blocks = openAiPartsToAnthropic(message.content);
  const calls = Array.isArray(message.tool_calls)
    ? message.tool_calls
    : message.function_call
      ? [message.function_call]
      : [];
  for (const call of calls) {
    if (!call || typeof call !== 'object') continue;
    const fn = call.function && typeof call.function === 'object' ? call.function : call;
    if (!fn.name) continue;
    const name = String(fn.name);
    blocks.push({
      type: 'tool_use',
      id: call.id ? String(call.id) : legacy.next(name),
      name,
      input: parseToolInput(fn.arguments),
    });
  }
  return blocks;
}

function openAiMessagesToAnthropic(
  sourceMessages: AiOpenAiMessage[],
  system: string[],
): AiAnthropicMessage[] {
  const legacy = createLegacyToolIds();
  const messages: AiAnthropicMessage[] = [];
  let pendingToolResults: AiContentBlock[] = [];
  const flushToolResults = (): void => {
    if (!pendingToolResults.length) return;
    messages.push({ role: 'user', content: pendingToolResults });
    pendingToolResults = [];
  };

  for (const message of sourceMessages) {
    if (!message || typeof message !== 'object') continue;
    const role = message.role;

    if (role === 'system' || role === 'developer') {
      const text = openAiContentText(message.content);
      if (text) system.push(text);
      continue;
    }

    if (role === 'tool' || role === 'function') {
      pendingToolResults.push(openAiToolResultBlock(message, legacy));
      continue;
    }

    flushToolResults();

    if (role === 'assistant') {
      const blocks = openAiAssistantBlocks(message, legacy);
      if (blocks.length) messages.push({ role: 'assistant', content: blocks });
      continue;
    }

    const blocks = openAiPartsToAnthropic(message.content);
    if (blocks.length) messages.push({ role: 'user', content: blocks });
  }
  flushToolResults();
  return messages;
}

function openAiRequestLimit(body: AiOpenAiRequest): number {
  const requestedMax = Number(body.max_tokens ?? body.max_completion_tokens);
  return Number.isFinite(requestedMax) && requestedMax > 0 ? Math.floor(requestedMax) : 4096;
}

function openAiRequestOptions(body: AiOpenAiRequest, out: AiAnthropicRequest): AiAnthropicRequest {
  if (body.temperature != null && Number.isFinite(Number(body.temperature))) {
    // OpenAI 允许 0–2，Anthropic 只接受 0–1，超出范围会被上游拒绝。
    out.temperature = Math.min(1, Math.max(0, Number(body.temperature)));
  }
  if (body.top_p != null && Number.isFinite(Number(body.top_p))) {
    out.top_p = Number(body.top_p);
  }
  if (typeof body.stop === 'string' && body.stop) {
    out.stop_sequences = [body.stop];
  } else if (Array.isArray(body.stop)) {
    const stops = body.stop.map(String).filter(Boolean);
    if (stops.length) out.stop_sequences = stops;
  }
  if (typeof body.user === 'string' && body.user) {
    out.metadata = { user_id: body.user };
  }
  if (body.tool_choice !== 'none') {
    const tools = openAiToolsToAnthropic(body.tools);
    if (tools.length) {
      out.tools = tools;
      const choice = openAiToolChoiceToAnthropic(body.tool_choice, body.parallel_tool_calls);
      if (choice) out.tool_choice = choice;
    }
  }
  if (body.stream === true) out.stream = true;
  return out;
}

/**
 * 把 OpenAI Chat Completions 请求转换成 Anthropic Messages 请求。
 * 用于 OpenAI 客户端接入 Sub-Deck，而上游是 Anthropic 协议的情况。
 */
export function openAiToAnthropicRequest(
  body: AiOpenAiRequest = {},
  model: unknown,
): AiAnthropicRequest {
  const system: string[] = [];
  const sourceMessages = Array.isArray(body.messages) ? body.messages : [];
  const messages = openAiMessagesToAnthropic(sourceMessages, system);

  const instruction = openAiSystemInstruction(body);
  if (instruction) system.push(instruction);

  // Anthropic Messages 至少需要一条 user/assistant 消息；只有 system 的
  // OpenAI 请求把 system 内容作为唯一一条 user 消息发送，避免上游 400。
  if (!messages.length) {
    const fallback = system.join('\n\n').trim() || 'Continue.';
    messages.push({ role: 'user', content: [{ type: 'text', text: fallback }] });
    system.length = 0;
  }

  const out: AiAnthropicRequest = {
    model: String(model || body.model || ''),
    max_tokens: openAiRequestLimit(body),
    messages,
  };
  if (system.length) out.system = system.join('\n\n');
  return openAiRequestOptions(body, out);
}
