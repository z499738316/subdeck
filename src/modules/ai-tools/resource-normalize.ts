/*
 * 资源输入归一化的纯封装（AI 工具专用）。
 *
 * 复用 3.0 B3b 的纯归一核心（src/modules/b3b/resources/normalize/index.js，
 * deps 注入 slug 解析），不依赖旧 resources 门面/私有目录；AI 工具只用于
 * rules / tvbox / raw / legado_book_source，不创建或修改 ai_model。
 */
import { HttpError } from '../../infra/errors.js';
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
import type { NormalizeDeps } from '../b3b/resources/normalize.js';
import type {
  NormalizeExistingLike,
  NormalizeInputLike,
} from '../b3b/resources/normalize/fields.js';

const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

function allocateResourceSlug({
  kind,
  ruleType,
  data,
}: {
  kind: string;
  ruleType: string;
  data: unknown;
}) {
  try {
    return allocateSlug({
      prefix: resourceSlugPrefix(kind, ruleType),
      // 边界：data 由组合根注入的工具数据 seam；未注入时按 data.js 既有语义抛错。
      exists: (candidate) =>
        isResourceSlugTaken(data as Parameters<typeof isResourceSlugTaken>[0], candidate),
    });
  } catch (err) {
    // 异常对象边界：只读取既有错误码判定字段。
    if ((err as { code?: unknown } | null | undefined)?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
      });
    }
    throw err;
  }
}

/* 旧 resolveResourceSlugInput 的纯等价实现：显式提交合法且非保留字才原样保留。 */
function createSlugResolver(data: unknown) {
  return function resolveResourceSlugInput(
    input: NormalizeInputLike | null | undefined,
    existing: NormalizeExistingLike | null | undefined,
    kind: string,
    ruleType: string,
    errors: string[],
    knownKinds: string[],
  ) {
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

function buildDeps(data: unknown): NormalizeDeps {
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
export function normalizeResourceInput(
  input: unknown,
  existing: unknown = null,
  data: unknown = null,
) {
  // 边界：input 来自模型工具参数（{content} 等），existing 为既有资源行视图，均沿用 base 的直接字段读取。
  return normalizeResourceFields(
    input as NormalizeInputLike,
    existing as NormalizeExistingLike | null,
    buildDeps(data),
  );
}
