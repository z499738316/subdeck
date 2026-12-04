/*
 * 模型行端点归一/校验（自 ai-config/models.js 抽出以控制文件规模）。
 * 端点属于模型行且可选：空数组表示“未配置，按有效类型+协议用默认端点”
 * （与 new-api 常规渠道一致）；非空时 name/type 行内唯一、与模型类型兼容、
 * chat≤16/非对话恰好 1。网关/测试连接/摘要通过 effectiveEndpoints 回退默认。
 */
import {
  AI_ENDPOINT_METHODS,
  aiEndpointCompatibleWithModelType,
  aiEndpointInfo,
  aiEndpointSemantic,
  aiEndpointTypeFromPath,
  aiModelTypeAllowsMultipleEndpoints,
  normalizeAiEndpointType,
} from '../../../../shared/ai/protocol/index.js';
import {
  AI_ENDPOINT_NAME_MAX,
  AI_MODEL_CONTROL_RE,
  AI_MODEL_ENDPOINT_MAX,
  aiFallbackEndpointsForType,
  normalizeAiModelEndpoints,
} from '../../../../shared/ai/models.js';
import { normalizeAiEndpointPath } from './endpoints.js';
import { rowEndpointField, unsupportedEndpointMessage } from './endpoint-fields.js';

function trimText(value) {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

function endpointNameField(item, type, info, field, seen, addError) {
  let name = trimText(item.name);
  if (!name) {
    if (Object.hasOwn(item, 'name')) addError('名称不能为空', field('name'));
    name = info?.short || type;
  } else if (name.length > AI_ENDPOINT_NAME_MAX) {
    addError(`名称不能超过 ${AI_ENDPOINT_NAME_MAX} 个字符`, field('name'));
  } else if (AI_MODEL_CONTROL_RE.test(name)) {
    addError('名称不能包含换行或控制字符', field('name'));
  }
  if (seen.names.has(name)) addError(`端点名称重复：${name}`, field('name'));
  else seen.names.set(name, field('name'));
  return name;
}

function endpointPathAndMethod(item, field, addError) {
  const pathResult = normalizeAiEndpointPath(item.path ?? '');
  if (pathResult.error) addError(pathResult.error, field('path'));
  const methodText = String(item.method ?? 'POST')
    .trim()
    .toUpperCase();
  const methodValid = AI_ENDPOINT_METHODS.includes(methodText);
  if (!methodValid) {
    addError(`method 仅支持 ${AI_ENDPOINT_METHODS.join(' / ')}`, field('method'));
  }
  return {
    path: pathResult.value || '',
    method: methodValid ? methodText : 'POST',
  };
}

/**
 * 端点类型解析（01 §3.3.2）：JSON 显式 type > path 后缀推导 > 报错要求补 type。
 * 显式 type 与推导不一致时以显式为准，只校验合法与兼容。
 */
function resolveEndpointType(item, path, field, addError) {
  const explicit = String(item.type ?? '').trim();
  if (explicit) {
    const result = normalizeAiEndpointType(explicit);
    if (result.error) addError(result.error, field('type'));
    return result.error ? null : result.value;
  }
  const derived = aiEndpointTypeFromPath(path);
  if (!derived) {
    addError('无法从路径识别类型，请在 JSON 中补充 type', field('type'));
    return null;
  }
  return derived;
}

/** 端点语义与模型类型兼容校验；返回 true 表示可以保存。 */
function assertEndpointCompatible(endpoint, effectiveType, field, addError) {
  const semantic = aiEndpointSemantic(endpoint);
  if (!semantic) {
    addError(`未知端点类型：${endpoint.type}`, field('type'));
    return false;
  }
  if (!aiEndpointCompatibleWithModelType(effectiveType, endpoint)) {
    addError(unsupportedEndpointMessage(effectiveType, semantic, endpoint.type), field('type'));
  }
  return true;
}

/** 单条端点归一/校验；返回可用端点或 null（错误已写入 addError）。 */
function normalizeEndpointItem(item, index, endpointIndex, effectiveType, seen, addError) {
  const field = (name) => rowEndpointField(index, endpointIndex, name);
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    addError('端点配置格式不正确', rowEndpointField(index, endpointIndex));
    return null;
  }
  const { path, method } = endpointPathAndMethod(item, field, addError);
  const type = resolveEndpointType(item, path, field, addError);
  if (!path || !type) return null;
  const info = aiEndpointInfo(type);
  const seenTypeKey = type.toLowerCase();
  if (seen.types.has(seenTypeKey)) {
    addError(`端点类型重复：${type}`, field('type'));
    return null;
  }
  seen.types.set(seenTypeKey, endpointIndex);
  const name = endpointNameField(item, type, info, field, seen, addError);
  const endpoint = { name, type, path, method };
  assertEndpointCompatible(endpoint, effectiveType, field, addError);
  return endpoint;
}

/** 逐条归一/校验模型行端点；返回归一后的端点数组（错误已写入 addError）。 */
function normalizeExplicitRowEndpoints(list, index, effectiveType, addError) {
  const endpoints = [];
  const seen = { types: new Map(), names: new Map() };
  // 数量类错误先报：与旧资源级端点校验的可读顺序一致（先“只允许 1 条/最多 16 条”）。
  if (list.length > AI_MODEL_ENDPOINT_MAX) {
    addError(`对话模型最多 ${AI_MODEL_ENDPOINT_MAX} 条端点`, rowEndpointField(index));
  }
  if (!aiModelTypeAllowsMultipleEndpoints(effectiveType) && list.length > 1) {
    addError('非对话模型只能有 1 条端点', rowEndpointField(index));
  }
  const limit = Math.min(list.length, AI_MODEL_ENDPOINT_MAX);
  for (let endpointIndex = 0; endpointIndex < limit; endpointIndex += 1) {
    const endpoint = normalizeEndpointItem(
      list[endpointIndex],
      index,
      endpointIndex,
      effectiveType,
      seen,
      addError,
    );
    if (endpoint) endpoints.push(endpoint);
  }
  return endpoints;
}

/**
 * 行端点归一：
 * - 显式提交数组：逐条校验；空数组合法（未配置，读取/路由用类型默认端点）；
 * - 缺省/空（旧客户端未提交）：按读取时实际生效的端点物化——
 *   资源级兼容子集，仍无则按有效类型默认；不改变旧资源的实际端点行为。
 */
export function normalizeRowEndpoints(rawEndpoints, index, effectiveType, shape, addError) {
  if (Array.isArray(rawEndpoints)) {
    if (!rawEndpoints.length) return [];
    return normalizeExplicitRowEndpoints(rawEndpoints, index, effectiveType, addError);
  }
  if (rawEndpoints === undefined || rawEndpoints === null) {
    return materializeRowEndpoints(shape, effectiveType);
  }
  addError('端点配置必须是数组', rowEndpointField(index));
  return materializeRowEndpoints(shape, effectiveType);
}

function materializeRowEndpoints(shape, effectiveType) {
  const fallback = aiFallbackEndpointsForType(shape.fallbackAi, effectiveType);
  const limit = aiModelTypeAllowsMultipleEndpoints(effectiveType) ? AI_MODEL_ENDPOINT_MAX : 1;
  return normalizeAiModelEndpoints(fallback.slice(0, limit));
}
