/*
 * B3b 资源输入归一化：复用 2.x 归一化核心（纯函数 + deps），把语义错误映射为
 * 422 validation_failed + fieldErrors；slug 分配改用注入 db 的 v3 实现。
 */
import { HttpError } from '../../../infra/errors.js';
import { normalizeResourceFields } from './normalize/index.js';
import { allocateResourceSlugV3, validateSubmittedSlug } from './repository.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { NormalizeAiModelResult } from './normalize/ai-model.js';
import type { NormalizeExistingLike, NormalizeInputLike } from './normalize/fields.js';
import type { ResourceWriteValue } from './write.js';

/** 422 fieldErrors 明细（normalize 核心返回的动态结构）。 */
export interface NormalizeDetail {
  field?: unknown;
  path?: unknown;
}

/** 归一化 deps：常量与注入的 slug 分配/AI 归一化（跨文件只此一处）。 */
export interface NormalizeDeps {
  KINDS: string[];
  BEHAVIORS: string[];
  FORMATS: string[];
  normalizeInterval: (value: unknown, fallback?: number) => number;
  normalizeSourceInterval: (value: unknown, fallback?: number) => number;
  SOURCE_SYNC_DEFAULT_INTERVAL: number;
  normalizeAiModelConfig(
    input: unknown,
    existing: unknown,
    options?: unknown,
  ): NormalizeAiModelResult;
  resolveResourceSlugInput: (
    input: NormalizeInputLike | null | undefined,
    existing: NormalizeExistingLike | null | undefined,
    kind: string,
    ruleType: string,
    errors: string[],
    knownKinds: string[],
  ) => string;
  [key: string]: unknown;
}

export interface NormalizeConstants {
  KINDS: string[];
  BEHAVIORS: string[];
  FORMATS: string[];
  normalizeInterval: (value: unknown, fallback?: number) => number;
  normalizeSourceInterval: (value: unknown, fallback?: number) => number;
  SOURCE_SYNC_DEFAULT_INTERVAL: number;
}

export interface NormalizeResult {
  errors: string[];
  errorDetails?: Array<NormalizeDetail | null | undefined>;
  warnings: string[];
  value: ResourceWriteValue;
}

export interface NormalizeDepsOptions {
  db: PlatformDatabase;
  normalizeAiModelConfig(
    input: unknown,
    existing: unknown,
    options?: unknown,
  ): NormalizeAiModelResult;
  constants: NormalizeConstants;
}

function detailPath(detail: NormalizeDetail | null | undefined) {
  const field = String(detail?.field || detail?.path || '').trim();
  if (!field) return 'body';
  if (/^(?:body|query|params)(?:\.|$)/.test(field)) return field;
  return `body.${field}`;
}

export function validationError(
  errors: unknown,
  errorDetails: Array<NormalizeDetail | null | undefined> = [],
) {
  const fieldErrors = (Array.isArray(errors) ? errors : []).slice(0, 20).map((message, index) => ({
    path: detailPath(errorDetails[index]),
    message: String(message || '字段校验未通过'),
  }));
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors,
  });
}

/** 由 service 注入 db 绑定的 slug 分配器与 AI 归一化依赖。 */
export function buildNormalizeDeps({
  db,
  normalizeAiModelConfig,
  constants,
}: NormalizeDepsOptions): NormalizeDeps {
  const resolveSlug = (
    input: NormalizeInputLike | null | undefined,
    existing: NormalizeExistingLike | null | undefined,
    kind: string,
    ruleType: string,
    errors: string[],
    knownKinds: string[],
  ) => {
    const submitted = validateSubmittedSlug(input?.slug, errors);
    if (submitted) return submitted;
    let slug = existing?.slug ?? '';
    if (!existing && knownKinds.includes(kind)) {
      slug = allocateResourceSlugV3(db, { kind, ruleType });
    }
    if (!slug) errors.push('公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符');
    return slug;
  };
  return { ...constants, normalizeAiModelConfig, resolveResourceSlugInput: resolveSlug };
}

export function normalizeInput(
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  deps: NormalizeDeps,
): NormalizeResult {
  return normalizeResourceFields(input, existing, deps);
}

export { normalizeResourceFields };
