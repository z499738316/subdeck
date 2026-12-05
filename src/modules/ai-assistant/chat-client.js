/*
 * Chat Completions 客户端工厂（3.0-B3a 参数化）。
 *
 * 请求构造、3xx 拒绝、超时与错误映射只有这一份实现；readAiConfig 与响应体
 * 上限由调用方注入。旧门面 upstream.js 用旧设置绑定默认客户端；3.0 AI 连接
 * 测试用 3.0 设置与固定安全错误映射。本文件不 import 旧 db/settings。
 */
import { HttpError } from '../../infra/errors.js';

export const AGENT_REQUEST_TIMEOUT_MS = 120_000;

function chatEndpoint(baseUrl) {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function normalizeToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls
    .map((call, index) => {
      const fn = call?.function || {};
      const name = String(fn.name || call?.name || '').trim();
      let args = fn.arguments ?? call?.arguments ?? {};
      if (typeof args !== 'string') {
        try {
          args = JSON.stringify(args ?? {});
        } catch {
          args = '{}';
        }
      }
      return {
        id: String(call?.id || `call_${index + 1}`),
        name,
        arguments: args,
      };
    })
    .filter((call) => call.name);
}

function messageContent(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('');
  }
  return '';
}

export function addUsage(total, usage) {
  if (!usage || typeof usage !== 'object') return total;
  const next = total ? { ...total } : {};
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === 'number') {
      next[key] = typeof next[key] === 'number' ? next[key] + value : value;
    } else {
      next[key] = value;
    }
  }
  return next;
}

export function isToolsUnsupported(err) {
  if (!(err instanceof HttpError)) return false;
  const message = String(err.message || '');
  if (!/\b(400|422)\b/.test(message)) return false;
  return /tools?|tool_choice|function[_ ]?call|functions|unsupported|not supported|不支持|非法参数|invalid/i.test(
    message,
  );
}

function buildChatPayload({ config, messages, maxTokens, tools, toolChoice }) {
  const payload = {
    model: config.model,
    messages,
    temperature: 0.2,
    stream: false,
  };
  if (maxTokens) payload.max_tokens = maxTokens;
  if (Array.isArray(tools) && tools.length) {
    payload.tools = tools;
    if (toolChoice) payload.tool_choice = toolChoice;
  }
  return payload;
}

function clientAbortedError() {
  const error = new Error('客户端已断开');
  error.code = 'CLIENT_ABORTED';
  return error;
}

/** 合并调用方超时与客户端断开 signal；断开时 fetch/流读取一并中止。 */
function requestSignal(timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, signal]) : signal;
}

async function postChatCompletion(endpoint, apiKey, payload, timeoutMs, fetchImpl, signal) {
  if (signal?.aborted) throw clientAbortedError();
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: requestSignal(timeoutMs, signal),
    });
  } catch (err) {
    // 客户端断开优先于超时/网络错误，路由层据此静默收尾、不写成功审计。
    if (signal?.aborted) throw clientAbortedError();
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new HttpError(504, 'AI 接口请求超时，请检查接口地址或网络');
    }
    throw new HttpError(502, `无法连接 AI 接口：${err?.cause?.message || err.message}`);
  }
  // 任何 3xx 一律拒绝：不跟随、不读 body，避免把 Key/对话发往未校验目标。
  if (response.status >= 300 && response.status < 400) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new HttpError(502, `AI 接口返回重定向（HTTP ${response.status}），已拒绝跟随`);
  }
  return response;
}

async function readTextLimited(response, maxBytes) {
  if (!maxBytes || !response.body) return response.text();
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(502, 'AI 接口响应体过大，已拒绝读取');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已取消/已释放 */
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

function throwResponseError(status, text) {
  let detail = text;
  try {
    const parsed = JSON.parse(text);
    detail = parsed?.error?.message || parsed?.message || text;
  } catch {
    /* 保留原始文本 */
  }
  const short = String(detail || '')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
  if (status === 401 || status === 403) {
    throw new HttpError(502, `AI 接口拒绝访问（${status}），请检查 API Key：${short}`);
  }
  if (status === 404) {
    throw new HttpError(502, `AI 接口路径不存在（404），请检查 baseURL 是否包含 /v1：${short}`);
  }
  throw new HttpError(502, `AI 接口返回 ${status}：${short}`);
}

function assertUsableContent({ choice, message, content, toolCalls }) {
  if (content.trim() || toolCalls.length) return;
  const reasoning = message.reasoning_content;
  if (choice?.finish_reason === 'length' && typeof reasoning === 'string' && reasoning.trim()) {
    throw new HttpError(
      502,
      'AI 模型只返回了推理过程，没有给出正文（输出额度被推理耗尽）；请提高输出上限或换用非推理模型',
    );
  }
  throw new HttpError(502, 'AI 接口未返回有效内容');
}

function parseChatResponse(text, config) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'AI 接口返回了无法解析的内容');
  }

  const choice = data?.choices?.[0];
  const message = choice?.message || {};
  const toolCalls = normalizeToolCalls(message.tool_calls);
  const content = messageContent(message.content);
  assertUsableContent({ choice, message, content, toolCalls });

  return {
    content,
    toolCalls,
    finishReason: choice?.finish_reason || '',
    usage: data.usage || null,
    model: data.model || config.model,
  };
}

export function createChatClient({
  readAiConfig,
  maxResponseBytes = 0,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof readAiConfig !== 'function') throw new Error('createChatClient 需要 readAiConfig');

  return async function callChatCompletions({
    messages,
    timeoutMs = AGENT_REQUEST_TIMEOUT_MS,
    maxTokens,
    tools,
    toolChoice,
    signal = null,
  }) {
    if (signal?.aborted) throw clientAbortedError();
    const config = readAiConfig();
    if (!config.apiKey) {
      throw new HttpError(400, '尚未配置 AI API Key，请先到「设置」中填写');
    }
    if (!config.model) {
      throw new HttpError(400, '尚未配置 AI 模型，请先到「设置」中填写');
    }

    const endpoint = chatEndpoint(config.baseUrl);
    const payload = buildChatPayload({ config, messages, maxTokens, tools, toolChoice });
    const response = await postChatCompletion(
      endpoint,
      config.apiKey,
      payload,
      timeoutMs,
      fetchImpl,
      signal,
    );
    const text = await readTextLimited(response, maxResponseBytes);
    if (!response.ok) throwResponseError(response.status, text);
    return parseChatResponse(text, config);
  };
}
