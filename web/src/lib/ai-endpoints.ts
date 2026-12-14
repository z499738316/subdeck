/*
 * AI 端点派生（前端唯一来源）：默认值/兼容/回退/JSON 双表示。
 * 内置端点目录与语义在 ai-endpoint-catalog.ts，本文件再导出，调用方仍从此处取用。
 */
import type { AiEndpoint } from './ai-endpoint-catalog';
import {
  AI_CHAT_ENDPOINT_TYPES,
  AI_ENDPOINT_INFO,
  AI_ENDPOINT_SHORT,
  AI_MODEL_TYPE_ENDPOINT,
  aiEndpointInfo,
  endpointDefaultName,
  endpointSemanticOf,
  endpointTypeLabel,
  endpointTypeShort,
} from './ai-endpoint-catalog';

export {
  AI_CHAT_ENDPOINT_TYPES,
  AI_ENDPOINT_INFO,
  AI_ENDPOINT_SHORT,
  AI_MODEL_TYPE_ENDPOINT,
  aiEndpointInfo,
  endpointDefaultName,
  endpointSemanticOf,
  endpointTypeLabel,
  endpointTypeShort,
};
export type { AiEndpoint, AiEndpointInfo } from './ai-endpoint-catalog';

export const AI_ENDPOINT_MAX = 16;

/** 路径后缀 → 内置端点类型（与后端 aiEndpointTypeFromPath 同一张表，长后缀优先）。 */
const ENDPOINT_PATH_TYPES: Array<[string, string]> = [
  ['/responses/compact', 'openai-response-compact'],
  ['/messages/count_tokens', 'anthropic'],
  ['/audio/transcriptions', 'audio-transcription'],
  ['/images/generations', 'image-generation'],
  ['/chat/completions', 'openai'],
  ['/audio/speech', 'audio-speech'],
  ['/responses', 'openai-response'],
  ['/embeddings', 'embeddings'],
  ['/moderations', 'moderation'],
  ['/messages', 'anthropic'],
  ['/rerank', 'jina-rerank'],
  ['/videos', 'openai-video'],
];

/** 从路径后缀推导端点类型；无法识别返回 null（需在 JSON 中补 type）。 */
export function endpointTypeFromPath(value: string): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const path = `/${raw.replace(/^\/+/, '').split(/[?#]/)[0].replace(/\/+$/, '')}`.toLowerCase();
  for (const [suffix, type] of ENDPOINT_PATH_TYPES) {
    if (path.endsWith(suffix)) return type;
  }
  return null;
}

export interface EndpointJsonLine {
  path: string;
  method: 'GET' | 'POST';
  type?: string;
}

export type EndpointJsonParse =
  { ok: true; endpoint: Required<EndpointJsonLine> } | { ok: false; error: string };

function pathProblem(path: string): string | null {
  if (!path) return '路径不能为空。';
  if (!path.startsWith('/')) return '路径必须以 / 开头。';
  if (path.startsWith('//')) return '端点路径不能以 // 开头。';
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) return '端点路径不能包含协议。';
  if (/[\p{Cc}\s]/u.test(path)) return '端点路径不能包含空白或控制字符。';
  if (path.includes('?') || path.includes('#')) return '端点路径不能包含查询串或锚点。';
  if (path.includes('\\')) return '端点路径不能包含反斜杠。';
  if (path.split('/').some((segment) => segment === '..')) return '端点路径不能包含 ..。';
  if (path.length > 512) return '端点路径不能超过 512 个字符。';
  return null;
}

function endpointTypeProblem(type: string, path: string): string | null {
  if (type.length > 64) return '端点类型不能超过 64 个字符。';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(type)) {
    return '端点类型只能包含字母、数字、点、下划线、冒号与连字符。';
  }
  if (endpointSemanticOf({ name: '', type, path, method: 'POST' })) return null;
  return `未知端点类型：${type}。`;
}

/**
 * 解析单行端点 JSON（01 §3.3 / 02 §2.7.3）：
 * 只接受 path/method/type；type 解析顺序为显式 > path 推导 > 要求补 type。
 */
export function parseEndpointJsonLine(text: string): EndpointJsonParse {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, error: '端点 JSON 不能为空。' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'JSON 格式错误。' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'JSON 必须是对象。' };
  }
  const source = parsed as Record<string, unknown>;
  if (Object.keys(source).some((key) => !['path', 'method', 'type'].includes(key))) {
    return { ok: false, error: 'JSON 只支持 path、method 与 type。' };
  }
  if (typeof source.path !== 'string') return { ok: false, error: '路径不能为空。' };
  const path = source.path.trim();
  const pathError = pathProblem(path);
  if (pathError) return { ok: false, error: pathError };
  if (source.method !== undefined && typeof source.method !== 'string') {
    return { ok: false, error: 'method 仅支持 GET 或 POST。' };
  }
  const methodText = String(source.method ?? 'POST')
    .trim()
    .toUpperCase();
  if (methodText !== 'GET' && methodText !== 'POST') {
    return { ok: false, error: 'method 仅支持 GET 或 POST。' };
  }
  const method: 'GET' | 'POST' = methodText === 'GET' ? 'GET' : 'POST';
  const explicit = typeof source.type === 'string' ? source.type.trim() : '';
  if (source.type !== undefined && typeof source.type !== 'string') {
    return { ok: false, error: 'type 必须是字符串。' };
  }
  if (explicit) {
    const typeError = endpointTypeProblem(explicit, path);
    if (typeError) return { ok: false, error: typeError };
    return { ok: true, endpoint: { path, method, type: explicit } };
  }
  const derived = endpointTypeFromPath(path);
  if (!derived) {
    return { ok: false, error: '无法从路径识别类型，请在 JSON 中补充 type。' };
  }
  return { ok: true, endpoint: { path, method, type: derived } };
}

/**
 * 端点 → 单行 JSON：path 可推导时省略 type（旧冲突值收敛）；
 * 无法推导时带上 type，保证旧端点可保存。`includeType` 用于预设/新增行。
 */
export function serializeEndpointJsonLine(
  endpoint: Pick<AiEndpoint, 'path' | 'method' | 'type'>,
  { includeType = false }: { includeType?: boolean } = {},
): string {
  const path = String(endpoint.path ?? '').trim();
  const method = String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
  const body: EndpointJsonLine = { path, method };
  const type = String(endpoint.type ?? '').trim();
  const derived = endpointTypeFromPath(path);
  // 显式/自定义 type 与 path 推导不同时保留 type（AC「旧端点 type 保留」，
  // 也避免自定义路径被收敛成与已有类型重复）；相同时省略，保持 JSON 简洁。
  if (type && (includeType || !derived || type.toLowerCase() !== derived.toLowerCase())) {
    body.type = type;
  }
  return JSON.stringify(body);
}

function normalizeModelType(value: string | null | undefined): string {
  const type = String(value ?? '')
    .trim()
    .toLowerCase();
  return type in AI_MODEL_TYPE_ENDPOINT ? type : 'chat';
}

/** 单条端点归一：type/path 必填；name 缺失按内置短名/类型补齐；method 归一 POST/GET。 */
export function normalizeEndpointValue(value: unknown): AiEndpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const rawPath = typeof source.path === 'string' ? source.path.trim() : '';
  // 1a 起端点路径必须是 /...；旧数据允许相对路径，读取时补前导 /（URL 语义不变）。
  const path =
    rawPath && !rawPath.startsWith('/') && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawPath)
      ? `/${rawPath}`
      : rawPath;
  const type =
    (typeof source.type === 'string' ? source.type.trim() : '') || endpointTypeFromPath(path) || '';
  if (!type || !path) return null;
  const rawName = typeof source.name === 'string' ? source.name.trim() : '';
  const method =
    String(source.method ?? '')
      .trim()
      .toUpperCase() === 'GET'
      ? 'GET'
      : 'POST';
  return { name: rawName || endpointDefaultName(type), type, path, method };
}

export function normalizeEndpointValues(value: unknown): AiEndpoint[] {
  if (!Array.isArray(value)) return [];
  const out: AiEndpoint[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const endpoint = normalizeEndpointValue(item);
    if (!endpoint) continue;
    const key = endpoint.type.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(endpoint);
  }
  return out;
}

export function endpointCompatibleWithType(modelType: string, endpoint: AiEndpoint): boolean {
  const semantic = endpointSemanticOf(endpoint);
  if (!semantic) return false;
  const type = normalizeModelType(modelType);
  if (type === 'chat') {
    return (AI_CHAT_ENDPOINT_TYPES as readonly string[]).includes(semantic);
  }
  return AI_MODEL_TYPE_ENDPOINT[type] === semantic;
}

export function compatibleEndpointsForType(
  endpoints: AiEndpoint[] | null | undefined,
  modelType: string,
): AiEndpoint[] {
  return (Array.isArray(endpoints) ? endpoints : []).filter((endpoint) =>
    endpointCompatibleWithType(modelType, endpoint),
  );
}

/** 行默认端点：chat 按协议选 OpenAI/Anthropic，非对话按类型唯一端点；包含 name。 */
export function defaultEndpointValuesForType(
  modelType: string,
  protocol = 'anthropic',
): AiEndpoint[] {
  const type = normalizeModelType(modelType);
  if (type === 'chat') {
    const value = protocol === 'openai' ? 'openai' : 'anthropic';
    const info = AI_ENDPOINT_INFO[value];
    return [
      { name: info.short, type: info.value, path: info.defaultPath, method: info.defaultMethod },
    ];
  }
  const info = AI_ENDPOINT_INFO[AI_MODEL_TYPE_ENDPOINT[type]];
  if (!info) return [];
  return [
    { name: info.short, type: info.value, path: info.defaultPath, method: info.defaultMethod },
  ];
}

/** 内置端点类型的完整预设 `{name, type, path, method}`（用于「添加端点」）。 */
export function endpointPresetForType(endpointType: string): AiEndpoint {
  const info = aiEndpointInfo(endpointType);
  if (info) {
    return {
      name: info.short,
      type: info.value,
      path: info.defaultPath,
      method: info.defaultMethod,
    };
  }
  const type = String(endpointType ?? '').trim();
  return { name: endpointDefaultName(type) || 'endpoint', type, path: '', method: 'POST' };
}

/** 端点名称在模型内的下一个可用值：Short、Short-2、Short-3…（区分大小写）。 */
export function nextEndpointName(endpointType: string, endpoints: AiEndpoint[]): string {
  const base = endpointDefaultName(endpointType) || 'endpoint';
  const used = new Set(
    (Array.isArray(endpoints) ? endpoints : [])
      .map((endpoint) => String(endpoint?.name ?? '').trim())
      .filter(Boolean),
  );
  if (!used.has(base)) return base;
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return base;
}

/** 行缺端点时的读取回退：资源级兼容子集 → 该类型默认端点（不写回）。 */
export function fallbackEndpointsForType(
  modelType: string,
  resourceEndpoints: AiEndpoint[] | null | undefined,
  protocol = 'anthropic',
): AiEndpoint[] {
  const compatible = compatibleEndpointsForType(
    normalizeEndpointValues(resourceEndpoints),
    modelType,
  );
  if (compatible.length) return compatible;
  return defaultEndpointValuesForType(modelType, protocol);
}

/** 所有行端点中第一个对话协议（用于 chat 默认端点）；无则回退资源 protocol。 */
export function chatProtocolOfEndpoints(
  endpoints: AiEndpoint[] | null | undefined,
  fallbackProtocol = 'anthropic',
): 'openai' | 'anthropic' {
  for (const endpoint of Array.isArray(endpoints) ? endpoints : []) {
    const semantic = endpointSemanticOf(endpoint);
    if (semantic === 'anthropic') return 'anthropic';
    if (
      semantic === 'openai' ||
      semantic === 'openai-response' ||
      semantic === 'openai-response-compact'
    ) {
      return 'openai';
    }
  }
  return fallbackProtocol === 'openai' ? 'openai' : 'anthropic';
}

/** 端点类型的完整展示文本（弹窗/错误用）。 */
export function endpointDisplay(type: string, path = ''): string {
  const info = aiEndpointInfo(type);
  return info ? `${info.short} · ${path || info.defaultPath}` : `${type} · ${path}`;
}

export type ParseEndpointsResult =
  { ok: true; endpoints: AiEndpoint[] } | { ok: false; error: string; line?: number };

function jsonErrorLine(text: string, error: unknown): number | undefined {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const lineMatch = /\bline (\d+)/i.exec(message);
  if (lineMatch) return Number(lineMatch[1]);
  const positionMatch = /position (\d+)/i.exec(message);
  if (!positionMatch) return undefined;
  const position = Math.min(Number(positionMatch[1]), text.length);
  return text.slice(0, position).split('\n').length;
}

function endpointEntryError(index: number): { ok: false; error: string } {
  return { ok: false, error: `第 ${index + 1} 条端点缺少必填字段` };
}

/**
 * 解析端点 JSON 文本（抽屉双表示的文本侧）：
 * - 语法错误 → `JSON 格式错误：第 N 行`（未知行号时省略）；
 * - 非数组 → `端点 JSON 必须是数组`；
 * - 条目非对象 / type/path 非字符串 / name 非字符串（null/缺失允许补齐）→ `第 N 条端点缺少必填字段`。
 * method 只做字符串归一（POST/GET），不在解析层拒绝。
 */
export function parseEndpointsJson(text: string): ParseEndpointsResult {
  const raw = String(text ?? '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const line = jsonErrorLine(raw, error);
    return line
      ? { ok: false, error: `JSON 格式错误：第 ${line} 行`, line }
      : { ok: false, error: 'JSON 格式错误' };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: '端点 JSON 必须是数组' };
  }
  const endpoints: AiEndpoint[] = [];
  parsed.forEach((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      endpoints.push({ name: '', type: '', path: '', method: 'POST' });
      return;
    }
    const source = item as Record<string, unknown>;
    const type = typeof source.type === 'string' ? source.type.trim() : '';
    const path = typeof source.path === 'string' ? source.path.trim() : '';
    const nameOk =
      source.name === undefined || source.name === null || typeof source.name === 'string';
    if (!type || !path || !nameOk) {
      endpoints.push({ name: '', type: '', path: '', method: 'POST' });
      return;
    }
    const method =
      String(source.method ?? '')
        .trim()
        .toUpperCase() === 'GET'
        ? 'GET'
        : 'POST';
    endpoints.push({
      name:
        (typeof source.name === 'string' ? source.name.trim() : '') || endpointDefaultName(type),
      type,
      path,
      method,
    });
  });
  const invalidIndex = endpoints.findIndex(
    (endpoint) => !endpoint.type || !endpoint.path || !endpoint.name,
  );
  if (invalidIndex >= 0) return endpointEntryError(invalidIndex);
  return { ok: true, endpoints };
}

/** 端点数组 → JSON 文本（抽屉双表示的数组侧，保存仍用数组）。 */
export function serializeEndpointsJson(endpoints: AiEndpoint[]): string {
  return JSON.stringify(Array.isArray(endpoints) ? endpoints : [], null, 2);
}
