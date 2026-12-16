/*
 * 资源版本 payload 域（S6-2 自 src/versions.js 原样移出）。
 * 只负责白名单 payload 构造、稳定序列化/哈希、内容字节数与 AI 标记；不读写 DB/网络。
 */
import crypto from 'node:crypto';
import { normalizeAiAuthMode, normalizeAiModelType } from '../../../../shared/ai/protocol/index.js';
import {
  aiModelRows,
  aiStoredRowPricing,
  normalizeAiModelBudgetValue,
  normalizeAiModelEndpoints,
} from '../../../../shared/ai/models.js';
import { stableStringify, VERSION_PAYLOAD_VERSION } from './shared.js';
import {
  migrateLegacyTtsTypeConfig,
  sanitizeTtsTypeConfigForRead,
} from '../ai-config/tts-config.js';
import type {
  AiBudgetValue,
  AiJsonObject,
  AiModelEndpoint,
  AiRowPricing,
} from '../../../../types/ai.js';

const AI_FIELD_KEYS = [
  'protocol',
  'endpoints',
  'modelType',
  'typeConfig',
  'limits',
  'baseUrl',
  'model',
  'models',
  'auth',
  'thinkingPolicy',
  'allowPrivate',
  'pricing',
];
const RULE_FIELD_KEYS = ['behavior', 'format'];

/** 快照里的 AI 连接配置（白名单字段；其余字段保持 unknown 由调用方守卫）。 */
export type PayloadAi = {
  protocol?: unknown;
  endpoints?: unknown;
  modelType?: unknown;
  typeConfig?: AiJsonObject;
  limits?: Record<string, unknown>;
  baseUrl?: unknown;
  model?: unknown;
  models?: unknown;
  auth?: unknown;
  thinkingPolicy?: unknown;
  allowPrivate?: unknown;
  pricing?: Record<string, unknown> | null;
  [key: string]: unknown;
};

/** 快照 payload：只含 {v,kind} + AI 白名单或规则字段 + content，绝不含密钥/来源链接。 */
export type VersionPayload = {
  v?: number;
  kind?: string;
  ai?: PayloadAi | null;
  content?: unknown;
  ruleType?: string;
  behavior?: string;
  format?: string;
  [key: string]: unknown;
};

/** payload 构造所需的资源视图/源（只读取白名单字段）。 */
export type VersionResource = {
  kind?: unknown;
  ruleType?: unknown;
  behavior?: unknown;
  format?: unknown;
  content?: unknown;
  ai?: PayloadAi | null;
  [key: string]: unknown;
};

/** 快照里的模型行（只含行字段 + 可选行 pricing/budget）。 */
type PayloadModelRow = {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints: AiModelEndpoint[];
  pricing?: AiRowPricing;
  budget?: AiBudgetValue;
};

/** AI 快照标记：是否允许局域网与是否需要鉴权。 */
export type AiPayloadFlags = {
  allowPrivate: boolean;
  requiresAuth: boolean;
};

function sha256(text: unknown) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function normalizePayloadKind(resource: VersionResource | null | undefined) {
  return resource?.kind === 'mihomo_rules' ? 'rules' : String(resource?.kind || '');
}

/** 版本 payload 里的 JSON 对象字段：只保留可序列化的普通对象，其余按空对象处理。 */
export function clonePlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  try {
    const cloned = JSON.parse(JSON.stringify(value));
    return cloned && typeof cloned === 'object' && !Array.isArray(cloned) ? cloned : {};
  } catch {
    return {};
  }
}

/*
 * 版本快照的模型列表：只保留模型行字段（model=上游名、mappings=对外名、enabled、
 * type、行端点、行 pricing），不含 effective* 派生值/回退端点/密钥。
 * 旧快照/旧资源没有 models 时按 ai.model 单条生成（mappings=[model]）。
 */
function payloadIsTts(ai: PayloadAi): boolean {
  const modelType = normalizeAiModelType(ai.modelType);
  const rows = Array.isArray(ai.models) ? ai.models : [];
  return (
    modelType === 'tts' ||
    rows.some((row) => {
      const record = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
      return (String(record.type || '') || modelType) === 'tts';
    })
  );
}

function sanitizePayloadTtsTypeConfig(ai: PayloadAi): Record<string, unknown> {
  const config = clonePlainObject(ai.typeConfig);
  return payloadIsTts(ai) ? sanitizeTtsTypeConfigForRead(config) : config;
}

function modelsForPayload(ai: PayloadAi = {}): PayloadModelRow[] {
  return aiModelRows(ai).map((row) => {
    const entry: PayloadModelRow = {
      model: row.model,
      mappings: [...row.mappings],
      enabled: row.enabled,
      type: row.type,
      // 端点属于模型行：快照只存原始行端点（含 name），不存 effective/资源级回退值。
      endpoints: normalizeAiModelEndpoints(row.endpoints),
    };
    // 行级 pricing：只在存储存在时保留原始 12 键；无则不写（未计费）。
    const pricing = aiStoredRowPricing(row.pricing);
    if (pricing) entry.pricing = pricing;
    // 模型预算：只保存/回读/版本，不执行；无配置不写。
    const budget = normalizeAiModelBudgetValue(row.budget);
    if (budget) entry.budget = budget;
    return entry;
  });
}

function normalizeAiForPayload(ai: PayloadAi = {}): PayloadAi {
  const pricing = ai.pricing || {};
  const payloadPricing: Record<string, unknown> = {
    mode:
      pricing.mode === 'per_request' || pricing.mode === 'per_unit' || pricing.mode === 'expression'
        ? pricing.mode
        : 'usage',
    expression: typeof pricing.expression === 'string' ? pricing.expression : '',
    input: Number(pricing.input) || 0,
    output: Number(pricing.output) || 0,
    cacheWrite: Number(pricing.cacheWrite) || 0,
    cacheRead: Number(pricing.cacheRead) || 0,
    request: Number(pricing.request) || 0,
    multiplier:
      pricing.multiplier === undefined || pricing.multiplier === null
        ? 1
        : Number(pricing.multiplier) || 0,
    configured: Boolean(pricing.configured),
  };
  // P2 的按单位计费字段（unit / unitSize / unitPrice）：旧快照没有时按缺省处理，
  // 新快照只在资源实际带值时才写，避免给旧资源制造无意义 diff。
  if (typeof pricing.unit === 'string' && pricing.unit) payloadPricing.unit = pricing.unit;
  if (Number.isFinite(Number(pricing.unitSize))) payloadPricing.unitSize = Number(pricing.unitSize);
  if (Number.isFinite(Number(pricing.unitPrice)))
    payloadPricing.unitPrice = Number(pricing.unitPrice);
  return {
    protocol: String(ai.protocol || 'anthropic'),
    endpoints: Array.isArray(ai.endpoints)
      ? ai.endpoints.map((item) => ({
          name: String(item?.name || item?.type || ''),
          type: String(item?.type || ''),
          path: String(item?.path || ''),
          method: String(item?.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
        }))
      : [],
    modelType: normalizeAiModelType(ai.modelType),
    typeConfig: sanitizePayloadTtsTypeConfig(ai),
    limits: clonePlainObject(ai.limits),
    baseUrl: String(ai.baseUrl || ''),
    model: String(ai.model || ''),
    models: modelsForPayload(ai),
    // 新快照只写 auto / none；历史旧值在写入前归一，旧版本行保持原样。
    auth: normalizeAiAuthMode(ai.auth),
    thinkingPolicy: String(ai.thinkingPolicy || 'auto'),
    allowPrivate: Boolean(ai.allowPrivate),
    pricing: payloadPricing,
  };
}

/** 规范化版本 payload；只包含 §3.2 允许的字段，绝不包含密钥/访问密钥/来源 URL。 */
export function buildVersionPayload(resource: VersionResource): VersionPayload {
  const kind = normalizePayloadKind(resource);
  const payload: VersionPayload = { v: VERSION_PAYLOAD_VERSION, kind };
  if (kind === 'ai_model') {
    payload.ai = normalizeAiForPayload(resource.ai || {});
    return payload;
  }
  if (kind === 'rules') {
    payload.ruleType = String(resource.ruleType || 'proxy');
    payload.behavior = String(resource.behavior || 'classical');
    payload.format = String(resource.format || 'text');
  }
  payload.content = String(resource.content ?? '');
  return payload;
}

/** 旧版本快照停止读回旧字段：剥离资源级 capabilities/budget 与废弃 TTS 键。 */
export function sanitizeLegacyVersionPayload(payload: VersionPayload): VersionPayload {
  if (payload.kind !== 'ai_model' || !payload.ai) return payload;
  const ai = payload.ai;
  const legacy = ai as Record<string, unknown>;
  const nextAi: PayloadAi = { ...ai };
  let changed = false;
  if (Object.hasOwn(legacy, 'capabilities')) {
    delete nextAi.capabilities;
    changed = true;
  }
  if (Object.hasOwn(legacy, 'budget')) {
    delete (nextAi as Record<string, unknown>).budget;
    changed = true;
  }
  if (payloadIsTts(ai)) {
    const cleaned = migrateLegacyTtsTypeConfig(ai.typeConfig).config;
    if (JSON.stringify(cleaned) !== JSON.stringify(ai.typeConfig || {})) {
      nextAi.typeConfig = cleaned;
      changed = true;
    }
  }
  return changed ? { ...payload, ai: nextAi } : payload;
}

export function versionPayloadHash(payload: VersionPayload | null | undefined): string {
  return sha256(stableStringify(payload));
}

export function versionContentBytes(payload: VersionPayload | null | undefined): number {
  if (!payload) return 0;
  if (payload.kind === 'ai_model') {
    return Buffer.byteLength(stableStringify(payload.ai || {}), 'utf8');
  }
  return Buffer.byteLength(String(payload.content ?? ''), 'utf8');
}

export function aiFlagsForPayload(
  payload: VersionPayload | null | undefined,
): AiPayloadFlags | null {
  if (!payload || payload.kind !== 'ai_model') return null;
  const ai = payload.ai || {};
  return {
    allowPrivate: Boolean(ai.allowPrivate),
    // 历史快照里的 x-api-key / bearer / 缺失同样视为需要鉴权。
    requiresAuth: normalizeAiAuthMode(ai.auth) !== 'none',
  };
}

/*
 * 版本 diff 的计费字段拆分：
 * - mode / expression 单独成行，方便看懂“计费方式/计费表达式”的变化；
 * - 其余价格字段仍合成一行“计费”，保持 1.27 的展示习惯；
 * - 旧快照缺少 mode/expression 时按 usage/空串比较，避免无意义的默认值 diff。
 */
function pricingRemainder(pricing: Record<string, unknown> | null | undefined) {
  if (!pricing || typeof pricing !== 'object') return {};
  const rest = { ...pricing };
  for (const key of ['mode', 'expression']) delete rest[key];
  return rest;
}

export function payloadFieldValue(payload: VersionPayload | null | undefined, key: string) {
  if (payload?.kind !== 'ai_model') return payload?.[key];
  const ai = payload.ai || {};
  if (key === 'pricing') return pricingRemainder(ai.pricing);
  if (key === 'pricing.mode') {
    return ai.pricing?.mode === 'per_request' ||
      ai.pricing?.mode === 'per_unit' ||
      ai.pricing?.mode === 'expression'
      ? ai.pricing.mode
      : 'usage';
  }
  if (key === 'pricing.expression') {
    return typeof ai.pricing?.expression === 'string' ? ai.pricing.expression : '';
  }
  // 1.32.2 及更早快照没有这 4 个字段：按 chat / 空能力 / 空配置比较，
  // 避免与新版默认值产生无意义 diff，恢复时也沿用同样的默认值。
  if (key === 'modelType') return normalizeAiModelType(ai.modelType);
  if (key === 'typeConfig') return sanitizePayloadTtsTypeConfig(ai);
  if (key === 'limits') return clonePlainObject(ai.limits);
  // 旧快照没有 models：按 model 单条比较/展示，单模型资源的 diff 结果与改造前一致。
  if (key === 'models') return modelsForPayload(ai);
  return ai[key];
}

/** 快照原始 ai.models 是否非空：新版快照才有 models 字段，旧快照没有。 */
function payloadHasModelRows(payload: VersionPayload | null | undefined) {
  const models = payload?.ai?.models;
  return Array.isArray(models) && models.length > 0;
}

/*
 * 模型名已是上游名、映射是对外名，改名有真实业务含义（客户端可见名变化），
 * 不再抑制「只改模型名」的 diff；单行多映射变化同样展示。
 */
export function changedFieldKeys(
  fromPayload: VersionPayload | null | undefined,
  toPayload: VersionPayload | null | undefined,
) {
  if (!fromPayload || !toPayload || fromPayload.kind !== toPayload.kind) return [];
  const keys: string[] =
    toPayload.kind === 'ai_model'
      ? [
          ...AI_FIELD_KEYS.filter((key) => key !== 'pricing'),
          'pricing.mode',
          'pricing.expression',
          'pricing',
        ]
      : toPayload.kind === 'rules'
        ? RULE_FIELD_KEYS
        : [];
  // 行端点是真源：两侧快照都有模型列表时，顶层 endpoints 只是兼容镜像，
  // 端点变化已由「模型列表」摘要（含端点类型）表达，不再重复输出「端点」行。
  const skipEndpointMirror = payloadHasModelRows(fromPayload) && payloadHasModelRows(toPayload);
  const changed: string[] = [];
  for (const key of keys) {
    if (key === 'endpoints' && skipEndpointMirror) continue;
    const from = payloadFieldValue(fromPayload, key);
    const to = payloadFieldValue(toPayload, key);
    if (stableStringify(from ?? null) !== stableStringify(to ?? null)) changed.push(key);
  }
  return changed;
}
