/*
 * AI 上游接口地址与端点归一化（S4-4 从 src/resources.js 搬移）。
 * src/resources.js 以同名再导出 normalizeAiBaseUrl。
 */
import {
  AI_ENDPOINT_MAX,
  AI_ENDPOINT_METHODS,
  AI_ENDPOINT_TYPES,
  aiEndpointCompatibleWithModelType,
  aiEndpointInfo,
  aiEndpointSemantic,
  aiModelTypeAllowsMultipleEndpoints,
  aiModelTypeInfo,
  defaultAiEndpointsForModelType,
  normalizeAiEndpointType,
} from '../../../shared/ai/protocol/index.js';
import { AI_PROTOCOLS } from './common.js';

/** 归一化 AI 上游接口地址；缺少协议时补 https://，去掉末尾斜杠与 hash。 */
export function normalizeAiBaseUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) return { error: '接口地址不能为空' };
  if (raw.length > 2048) return { error: '接口地址不能超过 2048 个字符' };
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: '接口地址不是合法的 URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '接口地址只支持 http/https' };
  }
  if (parsed.username || parsed.password) {
    return { error: '接口地址不能包含账号密码' };
  }
  if (!parsed.hostname) return { error: '接口地址缺少域名' };

  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  let normalized = parsed.toString();
  if (!parsed.pathname && !parsed.search) normalized = normalized.replace(/\/$/, '');
  return { value: normalized, parsed };
}

/**
 * 校验单条端点路径。对齐 new-api 的 Configuration：path 可以带开头的 /，
 * 也可以写成 anthropic/v1/messages 这样的相对路径；拼接时统一补 /。
 * 不接受完整 URL、协议相对地址、查询串或 .. 段。
 */
function normalizeAiEndpointPath(value) {
  const path = String(value ?? '').trim();
  if (!path) return { error: '端点路径不能为空' };
  if (path.length > 512) return { error: '端点路径不能超过 512 个字符' };
  if (path.startsWith('//')) return { error: '端点路径不能以 // 开头' };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) {
    return { error: '端点路径不能包含协议' };
  }
  // eslint-disable-next-line no-control-regex -- 有意拒绝 C0 控制字符、空格和 DEL
  if (/[\u0000- \u007f]/.test(path)) {
    return { error: '端点路径不能包含空白或控制字符' };
  }
  if (path.includes('?') || path.includes('#')) {
    return { error: '端点路径不能包含查询串或锚点' };
  }
  if (path.includes('\\')) return { error: '端点路径不能包含反斜杠' };
  if (path.split('/').some((segment) => segment === '..')) {
    return { error: '端点路径不能包含 ..' };
  }
  return { value: path };
}

function resolveAiEndpointList(rawEndpoints, existingAi, legacyProtocol, modelType, errors) {
  let list;
  if (rawEndpoints === undefined) {
    list =
      Array.isArray(existingAi?.endpoints) && existingAi.endpoints.length
        ? existingAi.endpoints
        : null;
  } else if (Array.isArray(rawEndpoints)) {
    list = rawEndpoints;
  } else {
    errors.push('端点配置必须是数组');
    list = [];
  }

  if (list === null) {
    const protocol = String(legacyProtocol ?? existingAi?.protocol ?? 'anthropic').trim();
    if (!AI_PROTOCOLS.includes(protocol)) {
      errors.push('未知的上游协议');
      list = defaultAiEndpointsForModelType(modelType, 'anthropic');
    } else {
      // chat 沿用 protocol（anthropic / openai）；非对话类型使用类型默认端点。
      list = defaultAiEndpointsForModelType(modelType, protocol);
    }
  } else if (!list.length) {
    errors.push('请至少添加一个端点');
  } else if (list.length > AI_ENDPOINT_MAX) {
    errors.push(`最多只能配置 ${AI_ENDPOINT_MAX} 个端点`);
  }
  return list;
}

function normalizeAiEndpointItem(item, seen, errors) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    errors.push('端点配置格式不正确');
    return;
  }
  const typeResult = normalizeAiEndpointType(item.type);
  if (typeResult.error) {
    errors.push(typeResult.error);
    return;
  }
  const type = typeResult.value;
  const info = aiEndpointInfo(type);
  const label = info?.label || type;
  const seenKey = type.toLowerCase();
  if (seen.has(seenKey)) {
    errors.push(`端点类型「${label}」重复`);
    return;
  }
  seen.add(seenKey);

  const pathResult = normalizeAiEndpointPath(item.path ?? info?.defaultPath ?? '');
  if (pathResult.error) errors.push(`${label}：${pathResult.error}`);
  const method = String(item.method ?? info?.defaultMethod ?? 'POST')
    .trim()
    .toUpperCase();
  if (!AI_ENDPOINT_METHODS.includes(method)) {
    errors.push(`${label}：只支持 ${AI_ENDPOINT_METHODS.join(' / ')} 方法`);
  }
  const path = pathResult.value || info?.defaultPath || '';
  if (!path) return;
  const endpoint = {
    type,
    path,
    method: AI_ENDPOINT_METHODS.includes(method) ? method : info?.defaultMethod || 'POST',
  };
  if (!aiEndpointSemantic(endpoint)) {
    errors.push(
      `端点类型「${type}」无法判断协议；请使用 ${AI_ENDPOINT_TYPES.join(' / ')} 之一，或让端点路径以 /v1/messages、/v1/chat/completions、/v1/responses、/v1/embeddings、/v1/rerank、/v1/audio/speech、/v1/audio/transcriptions、/v1/images/generations、/v1/videos、/v1/moderations 等标准端点结尾`,
    );
  }
  return endpoint;
}

/**
 * 归一化端点列表。未提供 endpoints 时兼容旧客户端的 protocol 字段，
 * 按协议生成一条默认端点；显式提供空数组则报错，避免模型没有可用入口。
 * 类型名支持 new-api 的四个内置类型，也允许自定义类型；自定义类型的
 * 协议由端点路径（或类型名关键词）推导，无法推导时拒绝保存。
 */
export function normalizeAiEndpoints(rawEndpoints, existingAi, legacyProtocol, modelType) {
  const errors = [];
  const list = resolveAiEndpointList(rawEndpoints, existingAi, legacyProtocol, modelType, errors);

  const endpoints = [];
  const seen = new Set();
  for (const item of list.slice(0, AI_ENDPOINT_MAX)) {
    const endpoint = normalizeAiEndpointItem(item, seen, errors);
    if (endpoint) endpoints.push(endpoint);
  }

  return { errors, endpoints };
}

/** 端点与模型类型的兼容校验：非对话类型只允许 1 条且语义必须匹配。 */
export function validateAiModelTypeEndpoints(modelType, endpoints, addError) {
  const info = aiModelTypeInfo(modelType);
  const label = info?.label || modelType;
  if (!aiModelTypeAllowsMultipleEndpoints(modelType) && endpoints.length > 1) {
    addError(`模型类型「${label}」只允许 1 个端点，请删除多余端点`, 'ai.endpoints');
  }
  const expected = (info?.allowedEndpointTypes || [])
    .map((type) => {
      const endpointInfo = aiEndpointInfo(type);
      return endpointInfo ? `${endpointInfo.label}（${endpointInfo.defaultPath}）` : type;
    })
    .join('、');
  endpoints.forEach((endpoint, index) => {
    if (aiEndpointCompatibleWithModelType(modelType, endpoint)) return;
    const semantic = aiEndpointSemantic(endpoint);
    const endpointLabel = aiEndpointInfo(semantic)?.label || endpoint.type || '未知端点';
    addError(
      `模型类型「${label}」不允许端点「${endpointLabel}」${expected ? `；请使用 ${expected}` : ''}`,
      `ai.endpoints.${index}`,
    );
  });
}
