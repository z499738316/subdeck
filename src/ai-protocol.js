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

/*
 * 端点类型与 new-api 的 Endpoint Type 对齐：
 * - openai：OpenAI Chat Completions；
 * - openai-response：OpenAI Responses；
 * - openai-response-compact：OpenAI Responses Compact；
 * - anthropic：Anthropic Messages。
 * 一个模型资源可以同时配置多条端点，客户端调用哪种入站接口，就按对应
 * 端点直通；网关只在 Chat Completions <-> Anthropic Messages 之间转换。
 */
export const AI_ENDPOINT_TYPES = [
  'openai',
  'openai-response',
  'openai-response-compact',
  'anthropic',
];

export const AI_ENDPOINT_METHODS = ['POST', 'GET'];

/*
 * AI 上游可写入的鉴权模式只有两种：
 * - auto：按本次实际端点的协议选择鉴权头（Anthropic → x-api-key，OpenAI 系 → Bearer）；
 * - none：上游不需要鉴权，任何鉴权头都不发送。
 * x-api-key / bearer 是 1.27 及更早版本的旧值，读取、保存与版本恢复时统一归一为 auto。
 */
export const AI_AUTH_MODES = ['auto', 'none'];

/**
 * 归一 AI 鉴权模式：仅精确的小写 none 保留，其余旧值、空值与未知值统一为 auto。
 * value 缺失（undefined / null）时使用 fallback，编辑场景由调用方传入当前生效值。
 */
export function normalizeAiAuthMode(value, fallback = 'auto') {
  const chosen = value === undefined || value === null ? fallback : value;
  return String(chosen ?? '').trim() === 'none' ? 'none' : 'auto';
}

// 端点数量上限：四个内置类型之外仍可追加自定义类型，避免无上限配置拖慢
// 测试连接与故障转移。
export const AI_ENDPOINT_MAX = 16;

// 自定义类型名会出现在 /v1/models 的 supported_endpoint_types 中，只允许
// 便于在 JSON、URL 和界面里安全展示的字符。
export const AI_ENDPOINT_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export const AI_ENDPOINT_INFO = {
  openai: {
    label: 'OpenAI Chat Completions',
    short: 'Chat',
    protocol: 'openai',
    defaultPath: '/v1/chat/completions',
    defaultMethod: 'POST',
  },
  'openai-response': {
    label: 'OpenAI Responses',
    short: 'Responses',
    protocol: 'openai',
    defaultPath: '/v1/responses',
    defaultMethod: 'POST',
  },
  'openai-response-compact': {
    label: 'OpenAI Responses Compact',
    short: 'Responses Compact',
    protocol: 'openai',
    defaultPath: '/v1/responses/compact',
    defaultMethod: 'POST',
  },
  anthropic: {
    label: 'Anthropic Messages',
    short: 'Anthropic',
    protocol: 'anthropic',
    defaultPath: '/v1/messages',
    defaultMethod: 'POST',
  },
};

/**
 * 取内置端点信息。只认对象自身的四个键，避免自定义类型名恰好是
 * constructor / __proto__ 时命中原型属性。
 */
export function aiEndpointInfo(type) {
  return Object.hasOwn(AI_ENDPOINT_INFO, type) ? AI_ENDPOINT_INFO[type] : null;
}

/** 老资源只有 protocol 时，按协议派生一条默认端点。 */
export function defaultAiEndpoints(protocol = 'anthropic') {
  const type = protocol === 'openai' ? 'openai' : 'anthropic';
  const info = aiEndpointInfo(type);
  return [{ type, path: info.defaultPath, method: info.defaultMethod }];
}

/**
 * 归一化端点类型名。内置的四个 new-api 类型名固定为小写；自定义类型保留
 * 用户输入，只校验字符与长度。返回 { value } 或 { error }。
 */
export function normalizeAiEndpointType(value) {
  const type = String(value ?? '').trim();
  if (!type) return { error: '端点类型不能为空' };
  if (type.length > 64) return { error: '端点类型不能超过 64 个字符' };
  if (!AI_ENDPOINT_TYPE_RE.test(type)) {
    return { error: '端点类型只能包含字母、数字、点、下划线、冒号与连字符' };
  }
  const lower = type.toLowerCase();
  return { value: AI_ENDPOINT_TYPES.includes(lower) ? lower : type };
}

/**
 * 端点对应的标准入站语义。与 new-api 的 Endpoint Type 对齐：
 * - 内置类型直接返回自身；
 * - 自定义类型先看路径后缀（例如 deepseek + anthropic/v1/messages）；
 * - 路径无法判断时，再按类型名关键词兜底（例如 my-claude-gateway）。
 * 返回 null 表示无法判断协议，保存时会被拒绝。
 */
export function aiEndpointSemantic(endpoint) {
  const type = String(endpoint?.type ?? '').trim();
  if (AI_ENDPOINT_TYPES.includes(type)) return type;

  const rawPath = String(endpoint?.path ?? '').trim();
  const path = rawPath
    ? `/${rawPath.replace(/^\/+/, '').replace(/\/+$/, '')}`.toLowerCase()
    : '';
  if (path.endsWith('/responses/compact')) return 'openai-response-compact';
  if (path.endsWith('/responses')) return 'openai-response';
  if (path.endsWith('/chat/completions')) return 'openai';
  if (path.endsWith('/messages/count_tokens')) return 'anthropic';
  if (path.endsWith('/messages')) return 'anthropic';

  const name = type.toLowerCase();
  if (name.includes('compact')) return 'openai-response-compact';
  if (name.includes('response')) return 'openai-response';
  if (
    name.includes('anthropic') ||
    name.includes('claude') ||
    name.includes('messages')
  ) {
    return 'anthropic';
  }
  if (
    name.includes('openai') ||
    name.includes('chat') ||
    name.includes('completion')
  ) {
    return 'openai';
  }
  return null;
}

/** 从端点集合推导兼容旧逻辑的单协议字段（有 Anthropic 语义端点即为 anthropic）。 */
export function aiEndpointProtocol(endpoints, fallback = 'anthropic') {
  const semantics = new Set(
    (Array.isArray(endpoints) ? endpoints : [])
      .map((item) => aiEndpointSemantic(item))
      .filter(Boolean)
  );
  if (semantics.has('anthropic')) return 'anthropic';
  if (semantics.size) return 'openai';
  return fallback === 'openai' ? 'openai' : 'anthropic';
}

/** 取资源的端点列表；老数据按 ai.protocol 派生。 */
export function aiEndpointsOf(ai) {
  return Array.isArray(ai?.endpoints) && ai.endpoints.length
    ? ai.endpoints
    : defaultAiEndpoints(ai?.protocol);
}

/**
 * 按端点类型取配置，未配置时返回 null。
 * 先精确匹配类型名；没有时按端点语义匹配，让自定义类型（如 deepseek +
 * anthropic/v1/messages）也能服务对应的入站接口。
 */
export function findAiEndpoint(ai, type) {
  const endpoints = aiEndpointsOf(ai);
  const exact = endpoints.find((item) => item?.type === type);
  if (exact) return exact;
  return endpoints.find((item) => aiEndpointSemantic(item) === type) || null;
}

/**
 * 把端点路径拼到 base URL 后面。base 可以填服务根地址、/v1 根地址，
 * 也可以直接填完整端点地址：
 * - https://api.deepseek.com + /v1/chat/completions
 * - https://api.openai.com/v1 + /v1/chat/completions（不重复 /v1）
 * - https://api.deepseek.com/anthropic + /v1/messages
 * - https://api.anthropic.com/v1/messages（base 已是完整端点）
 */
export function buildAiEndpointUrl(baseUrl, endpointPath) {
  const url = new URL(String(baseUrl));
  const base = trimTrailingSlash(url.pathname || '');
  const ep = `/${String(endpointPath || '').replace(/^\/+/, '')}`;
  const baseLower = base.toLowerCase();
  const epLower = ep.toLowerCase();

  let pathname;
  if (!base) {
    pathname = ep;
  } else if (baseLower.endsWith(epLower)) {
    pathname = base;
  } else if (epLower.startsWith('/v1/') && baseLower.endsWith('/v1')) {
    pathname = `${base}${ep.slice('/v1'.length)}`;
  } else {
    pathname = `${base}${ep}`;
  }
  url.pathname = pathname;
  url.hash = '';
  return url.toString();
}

/** count_tokens 路径从 Anthropic Messages 端点路径派生。 */
export function buildCountTokensEndpointPath(anthropicEndpoint) {
  const raw = String(
    anthropicEndpoint?.path || AI_ENDPOINT_INFO.anthropic.defaultPath
  ).replace(/\/+$/, '');
  if (/\/count_tokens$/i.test(raw)) return raw;
  if (/\/messages$/i.test(raw)) return `${raw}/count_tokens`;
  return `${raw}/count_tokens`;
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
/* OpenAI -> Anthropic 请求（OpenAI 客户端入站）                       */
/* ------------------------------------------------------------------ */

function openAiContentText(content) {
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

function openAiImageToAnthropic(part) {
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

function openAiPartsToAnthropic(content) {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts = [];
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

function parseOpenAiToolInput(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function openAiToolsToAnthropic(tools) {
  if (!Array.isArray(tools)) return [];
  const result = [];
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

function openAiToolChoiceToAnthropic(choice, parallelToolCalls) {
  let out = null;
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

function openAiSystemInstruction(body) {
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

/**
 * 把 OpenAI Chat Completions 请求转换成 Anthropic Messages 请求。
 * 用于 OpenAI 客户端接入 Sub-Deck，而上游是 Anthropic 协议的情况。
 */
export function openAiToAnthropicRequest(body = {}, model) {
  const system = [];
  const messages = [];
  let pendingToolResults = [];
  let legacyToolCounter = 0;
  const legacyToolIds = new Map();
  // 旧版 functions 协议没有 call id：tool_use 生成确定性 id，
  // 后续 role=function 的消息按函数名取回同一个 id。
  const nextLegacyToolId = (name) => {
    legacyToolCounter += 1;
    const safe = String(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'tool';
    const id = `toolu_legacy_${safe}_${legacyToolCounter}`;
    const queue = legacyToolIds.get(String(name)) || [];
    queue.push(id);
    legacyToolIds.set(String(name), queue);
    return id;
  };
  const takeLegacyToolId = (name) => {
    const queue = legacyToolIds.get(String(name));
    return queue?.length ? queue.shift() : '';
  };
  const flushToolResults = () => {
    if (!pendingToolResults.length) return;
    messages.push({ role: 'user', content: pendingToolResults });
    pendingToolResults = [];
  };
  const sourceMessages = Array.isArray(body.messages) ? body.messages : [];

  for (const message of sourceMessages) {
    if (!message || typeof message !== 'object') continue;
    const role = message.role;

    if (role === 'system' || role === 'developer') {
      const text = openAiContentText(message.content);
      if (text) system.push(text);
      continue;
    }

    if (role === 'tool' || role === 'function') {
      const legacyName = String(message.name || '');
      const toolUseId = message.tool_call_id
        ? String(message.tool_call_id)
        : role === 'function'
          ? takeLegacyToolId(legacyName) || legacyName
          : legacyName;
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: openAiContentText(message.content),
      });
      continue;
    }

    flushToolResults();

    if (role === 'assistant') {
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
          id: call.id ? String(call.id) : nextLegacyToolId(name),
          name,
          input: parseOpenAiToolInput(fn.arguments),
        });
      }
      if (blocks.length) messages.push({ role: 'assistant', content: blocks });
      continue;
    }

    const blocks = openAiPartsToAnthropic(message.content);
    if (blocks.length) messages.push({ role: 'user', content: blocks });
  }
  flushToolResults();

  const instruction = openAiSystemInstruction(body);
  if (instruction) system.push(instruction);

  // Anthropic Messages 至少需要一条 user/assistant 消息；只有 system 的
  // OpenAI 请求把 system 内容作为唯一一条 user 消息发送，避免上游 400。
  if (!messages.length) {
    const fallback = system.join('\n\n').trim() || 'Continue.';
    messages.push({ role: 'user', content: [{ type: 'text', text: fallback }] });
    system.length = 0;
  }

  const requestedMax = Number(body.max_tokens ?? body.max_completion_tokens);
  const out = {
    model: String(model || body.model || ''),
    max_tokens: Number.isFinite(requestedMax) && requestedMax > 0 ? Math.floor(requestedMax) : 4096,
    messages,
  };
  if (system.length) out.system = system.join('\n\n');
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
/* Anthropic -> OpenAI 响应（OpenAI 客户端入站）                       */
/* ------------------------------------------------------------------ */

function newCompletionId() {
  return `chatcmpl-${crypto.randomUUID().replace(/-/g, '')}`;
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

/* ------------------------------------------------------------------ */
/* OpenAI SSE -> Anthropic SSE                                         */
/* ------------------------------------------------------------------ */

/**
 * 判断上游响应里的 error 字段是否真的表示错误。
 * 部分兼容上游会在正常 chunk / 正常响应里带 error:null/false/0/""/{} 或
 * {code:0}/{code:"0"} 这类占位值，不能据此中断流或改写正常数据。
 */
export function hasMeaningfulUpstreamError(value) {
  if (typeof value === 'string') return value !== '';
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  // `error:true` 是非标准但含义明确的错误标记；`error:false` 是常见占位。
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.length > 0;
  if (!value || typeof value !== 'object') return false;
  if (typeof value.message === 'string' && value.message.trim() !== '') return true;
  // 个别兼容上游把 message 写成非空对象/数组；这也是错误详情，
  // 不能因为不是字符串就当成占位值而放行。
  if (value.message && typeof value.message === 'object') {
    if (Array.isArray(value.message)) {
      if (value.message.length > 0) return true;
    } else if (Object.keys(value.message).length > 0) {
      return true;
    }
  }
  if (typeof value.type === 'string' && value.type !== '') return true;
  const code = typeof value.code === 'string' ? value.code.trim() : value.code;
  if (typeof code === 'string' && code !== '' && code !== '0') return true;
  if (typeof code === 'number' && code !== 0) return true;
  // 兜底：除 code/message/type 外还有带内容的字段才算真实错误。
  // {code:0, detail:null/0/false} 这类占位对象不能误判，否则正常流会被中断。
  return Object.entries(value).some(([key, item]) => {
    if (key === 'code' || key === 'message' || key === 'type') return false;
    if (item === null || item === undefined || item === '') return false;
    if (Array.isArray(item)) return item.length > 0;
    if (typeof item === 'object') return Object.keys(item).length > 0;
    // 未知字段里的 0/false 同样是空占位；非空字符串、非零数字和 true 才算内容。
    if (typeof item === 'number') return item !== 0;
    if (typeof item === 'boolean') return item;
    return true;
  });
}

export function sseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function parseSseFrame(block) {
  let event = '';
  const data = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  return { event, data: data.join('\n') };
}

/**
 * SSE 规范允许 CR、LF、CRLF 三种行终止符。末尾单独的 CR 可能是跨 chunk
 * 的 CRLF 前半段，先保留到下一个 chunk，避免把一次换行误拆成两次空行；
 * 若它前面已经是 CR/LF，则无论后面是否接 LF 都构成空行边界，可以直接归一化。
 */
function normalizeSseNewlines(buffer) {
  const prev = buffer[buffer.length - 2];
  const holdCr =
    buffer.endsWith('\r') && prev !== '\r' && prev !== '\n';
  const body = holdCr ? buffer.slice(0, -1) : buffer;
  const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return holdCr ? `${normalized}\r` : normalized;
}

/**
 * 解析 OpenAI 风格的 SSE 流。
 * 默认逐条返回 data 字符串；withEvent=true 时返回 { event, data }，
 * 供调用方识别 `event: error` 这类只靠 data 无法判断的错误帧。
 * 同时兼容 Anthropic 上游（网关直接透传时会走另一条路径）。
 */
export async function* readSseEvents(stream, { withEvent = false, onDone } = {}) {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = normalizeSseNewlines(buffer);
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const { event, data } = parseSseFrame(block);
        // 空 data 的 `event: error` 也要让调用方看到，否则会被当成正常结束。
        if (data || (withEvent && event)) {
          // `event: error` + `data: [DONE]` 是矛盾形状：错误帧不能因为
          // data 恰好是结束标记就被当成正常结束。
          const errorEvent =
            withEvent && event.trim().toLowerCase() === 'error';
          if (data.trim() === '[DONE]' && !errorEvent) {
            // `[DONE]` 是合法的流结束标记；调用方据此区分“正常空流”和
            // “整条流没有任何事件行”的异常响应（如误标为 SSE 的 JSON 错误体）。
            if (typeof onDone === 'function') onDone();
            return;
          }
          yield withEvent ? { event, data } : data;
        }
        index = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n?/g, '\n').trim();
    if (buffer) {
      const { event, data } = parseSseFrame(buffer);
      // 与流内分支保持一致：最后一个事件块缺少结尾空行时，非 error 事件下的
      // `data: [DONE]` 仍然是结束标记，不能当成普通帧交给调用方误判为错误。
      const errorEvent = withEvent && event.trim().toLowerCase() === 'error';
      if (data.trim() === '[DONE]' && !errorEvent) {
        if (typeof onDone === 'function') onDone();
        return;
      }
      if (data || (withEvent && event)) {
        yield withEvent ? { event, data } : data;
      }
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
      buffer = normalizeSseNewlines(buffer);
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (block.trim()) yield block;
        index = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n?/g, '\n');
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
    // 部分兼容服务会在 200 的 SSE 流里推送 error 对象；
    // error:{} / {code:0} 等占位值不能中断正常流。
    if (hasMeaningfulUpstreamError(chunk.error)) {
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

/* ------------------------------------------------------------------ */
/* Anthropic SSE -> OpenAI SSE（OpenAI 客户端入站）                    */
/* ------------------------------------------------------------------ */

function buildOpenAiChunk(id, created, model, delta, finishReason = null, usage = null) {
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

function buildOpenAiUsage(id, created, model, usage) {
  return `data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [],
    usage,
  })}\n\n`;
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
      Number(usage.cache_read_input_tokens) || 0
    );
    this.cacheCreationTokens = Math.max(
      this.cacheCreationTokens,
      Number(usage.cache_creation_input_tokens) || 0
    );
    if (usage.output_tokens != null) {
      this.outputTokens = Math.max(this.outputTokens, Number(usage.output_tokens) || 0);
    }
  }

  usagePayload() {
    const prompt =
      this.inputTokens + this.cacheReadTokens + this.cacheCreationTokens;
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

  /** 处理一条 Anthropic SSE 事件（已 JSON.parse 的对象）。 */
  pushEvent(event) {
    if (this.finished || !event || typeof event !== 'object') return '';
    switch (event.type) {
      case 'message_start':
        this.captureUsage(event.message?.usage);
        return '';
      case 'content_block_start': {
        const block = event.content_block;
        if (block?.type !== 'tool_use') return '';
        const blockIndex = Number(event.index) || 0;
        const toolIndex = this.nextToolIndex;
        this.nextToolIndex += 1;
        this.toolBlocks.set(blockIndex, { index: toolIndex });
        this.hasToolCalls = true;
        return (
          this.start() +
          this.chunk({
            tool_calls: [
              {
                index: toolIndex,
                id: String(
                  block.id || `call_${crypto.randomUUID().replace(/-/g, '')}`
                ),
                type: 'function',
                function: {
                  name: String(block.name || ''),
                  arguments: '',
                },
              },
            ],
          })
        );
      }
      case 'content_block_delta': {
        const delta = event.delta || {};
        if (delta.type === 'text_delta') {
          const text = String(delta.text || '');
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
      case 'message_delta':
        if (event.delta?.stop_reason) this.stopReason = event.delta.stop_reason;
        this.captureUsage(event.usage);
        return '';
      case 'message_stop':
        return this.finish();
      case 'error':
        return this.error(
          event.error?.message || event.message || '上游流式响应返回错误'
        );
      default:
        return '';
    }
  }

  finish() {
    if (this.finished) return '';
    this.finished = true;
    let out = this.start();
    out += this.chunk(
      {},
      mapAnthropicStopReasonToOpenAi(this.stopReason, this.hasToolCalls)
    );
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
