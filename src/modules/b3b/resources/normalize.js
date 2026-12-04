/*
 * B3b 资源输入归一化：复用 2.x 归一化核心（纯函数 + deps），把语义错误映射为
 * 422 validation_failed + fieldErrors；slug 分配改用注入 db 的 v3 实现。
 */
import { HttpError } from '../../../infra/errors.js';
import { normalizeResourceFields } from './normalize/index.js';
import { allocateResourceSlugV3, validateSubmittedSlug } from './repository.js';

function detailPath(detail) {
  const field = String(detail?.field || detail?.path || '').trim();
  if (!field) return 'body';
  if (/^(?:body|query|params)(?:\.|$)/.test(field)) return field;
  return `body.${field}`;
}

export function validationError(errors, errorDetails = []) {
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
export function buildNormalizeDeps({ db, normalizeAiModelConfig, constants }) {
  const resolveSlug = (input, existing, kind, ruleType, errors, knownKinds) => {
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

export function normalizeInput(input, existing, deps) {
  return normalizeResourceFields(input, existing, deps);
}

export { normalizeResourceFields };
