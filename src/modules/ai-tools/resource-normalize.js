/*
 * 资源输入归一化的纯封装（AI 工具专用）。
 *
 * 复用 3.0 B3b 的纯归一核心（deps 注入 slug 解析，不 import 旧
 * src/modules/slug/service.js 或旧 resources 私有目录），deps 与旧
 * resources/core/normalize.js 完全一致；AI 工具只用于 rules / tvbox / raw /
 * legado_book_source，不创建或修改 ai_model。
 */
import { HttpError } from '../../errors.js';
import {
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../shared/slug.js';
import { normalizeResourceFields } from '../b3b/resources/normalize/index.js';
import { normalizeAiModelConfig } from '../b3b/resources/ai-config/model-config.js';
import { BEHAVIORS, FORMATS, KINDS } from '../b3b/resources/constants.js';
import {
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeInterval,
  normalizeSourceInterval,
} from '../b3b/resources/intervals.js';

import { isResourceSlugTaken } from './data.js';

const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

function allocateResourceSlug({ kind, ruleType, data }) {
  try {
    return allocateSlug({
      prefix: resourceSlugPrefix(kind, ruleType),
      exists: (candidate) => isResourceSlugTaken(data, candidate),
    });
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
      });
    }
    throw err;
  }
}

/* 旧 resolveResourceSlugInput 的纯等价实现：显式提交合法且非保留字才原样保留。 */
function createSlugResolver(data) {
  return function resolveResourceSlugInput(input, existing, kind, ruleType, errors, knownKinds) {
    if (input?.slug !== undefined && input?.slug !== null) {
      const submitted = String(input.slug).trim();
      if (submitted && (!isValidSlug(submitted) || isReservedSlug(submitted))) {
        errors.push(SLUG_ERROR_MESSAGE);
      }
      if (submitted) return submitted;
    }
    let slug = existing?.slug ?? '';
    if (!existing && knownKinds.includes(kind)) {
      slug = allocateResourceSlug({ kind, ruleType, data });
    }
    if (!slug) errors.push(SLUG_ERROR_MESSAGE);
    return slug;
  };
}

function buildDeps(data) {
  return {
    KINDS,
    BEHAVIORS,
    FORMATS,
    normalizeInterval,
    normalizeSourceInterval,
    SOURCE_SYNC_DEFAULT_INTERVAL,
    normalizeAiModelConfig,
    resolveResourceSlugInput: createSlugResolver(data),
  };
}

/** 归一化并校验资源字段；返回 { errors, errorDetails, warnings, value }。 */
export function normalizeResourceInput(input, existing = null, data = null) {
  return normalizeResourceFields(input, existing, buildDeps(data));
}
