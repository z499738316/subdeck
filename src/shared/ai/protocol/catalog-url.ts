import { AI_ENDPOINT_INFO } from './catalog-endpoint-info.js';
import type { AiEndpointConfig } from '../../../types/ai.js';

const ANTHROPIC_DEFAULT_VERSION = '2023-06-01';

function trimTrailingSlash(value: string) {
  return String(value || '').replace(/\/+$/, '');
}

/**
 * 把端点路径拼到 base URL 后面。base 可以填服务根地址、/v1 根地址，
 * 也可以直接填完整端点地址：
 * - https://api.deepseek.com + /v1/chat/completions
 * - https://api.openai.com/v1 + /v1/chat/completions（不重复 /v1）
 * - https://api.deepseek.com/anthropic + /v1/messages
 * - https://api.anthropic.com/v1/messages（base 已是完整端点）
 */
export function buildAiEndpointUrl(baseUrl: unknown, endpointPath: unknown) {
  const url = new URL(String(baseUrl));
  const base = trimTrailingSlash(url.pathname || '');
  // 适配器可能把查询参数拼在端点路径里（例如 Azure 的 api-version）。
  // 查询参数必须写入 search，不能作为 pathname 被百分号编码。
  const rawEndpoint = String(endpointPath || '');
  const queryIndex = rawEndpoint.indexOf('?');
  const rawPath = queryIndex >= 0 ? rawEndpoint.slice(0, queryIndex) : rawEndpoint;
  const endpointQuery = queryIndex >= 0 ? rawEndpoint.slice(queryIndex + 1) : null;
  const ep = `/${rawPath.replace(/^\/+/, '')}`;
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
  if (endpointQuery !== null) url.search = endpointQuery ? `?${endpointQuery}` : '';
  url.hash = '';
  return url.toString();
}

/** count_tokens 路径从 Anthropic Messages 端点路径派生。 */
export function buildCountTokensEndpointPath(
  anthropicEndpoint: AiEndpointConfig | null | undefined,
) {
  const raw = String(anthropicEndpoint?.path || AI_ENDPOINT_INFO.anthropic.defaultPath).replace(
    /\/+$/,
    '',
  );
  if (/\/count_tokens$/i.test(raw)) return raw;
  if (/\/messages$/i.test(raw)) return `${raw}/count_tokens`;
  return `${raw}/count_tokens`;
}

/**
 * 根据用户填写的 base URL 生成真实上游地址。
 * 支持 base 已包含 /v1、/messages 或 /chat/completions 的情况。
 */
export function buildAiEndpoint(baseUrl: unknown, protocol: unknown, endpoint = 'messages') {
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

export function defaultAnthropicVersion(value: unknown) {
  const version = String(value || '').trim();
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(version) ? version : ANTHROPIC_DEFAULT_VERSION;
}
