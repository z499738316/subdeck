/*
 * ai_model 资源分支（S4-5 从 src/resources.js 搬移）。
 * normalizeAiModelConfig 由 src/resources.js 经 deps 注入：ai-config/ 是 resources.js 的私有目录，
 * 本目录不直接引用它（分层「目录私有」规则）。
 */
import type { ResourceWriteAi } from '../write.js';
import type {
  NormalizeContext,
  NormalizeExistingLike,
  NormalizeInputLike,
  NormalizeState,
} from './fields.js';

/** 注入的 AI 归一化返回形状（errors/warnings/errorDetails + 可写入值）。 */
export type NormalizeAiModelResult = {
  errors: string[];
  errorDetails?: NormalizeContext['errorDetails'];
  warnings: string[];
  value: ResourceWriteAi;
};

/** 注入的 AI 归一化回调（deps 契约，3.0 管理端由 resources/service 绑定）。 */
export type NormalizeAiModelConfigFn = (
  input: unknown,
  existing: unknown,
  options?: unknown,
) => NormalizeAiModelResult;

/** 本分支只使用 AI 归一化回调与同步间隔默认值。 */
export type AiModelDeps = {
  normalizeAiModelConfig(
    input: unknown,
    existing: unknown,
    options?: unknown,
  ): NormalizeAiModelResult;
  SOURCE_SYNC_DEFAULT_INTERVAL: number;
};

export function applyAiModel(
  state: NormalizeState,
  input: NormalizeInputLike,
  existing: NormalizeExistingLike | null | undefined,
  ctx: NormalizeContext,
  deps: AiModelDeps,
) {
  const { normalizeAiModelConfig, SOURCE_SYNC_DEFAULT_INTERVAL } = deps;
  if (Object.hasOwn(input, 'ai') && input.ai !== undefined) {
    const candidate = input.ai;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      ctx.errors.push('AI 配置格式不正确');
      ctx.errorDetails.push({ field: 'ai', message: 'AI 配置格式不正确' });
      return;
    }
  }
  // AI 模型资源是一份上游连接配置，不保存文本内容、来源链接或访问密钥。
  state.content = '';
  state.sourceUrl = '';
  state.sourceAutoUpdate = false;
  state.sourceInterval = SOURCE_SYNC_DEFAULT_INTERVAL;
  state.accessToken = '';
  state.behavior = 'classical';
  state.format = 'text';
  state.interval = 86400;
  // 未提交 ai（仅改名称/描述/启停等）时沿用既有配置：把既有视图作为提交值归一，
  // 保证 TTS 整对象保存语义不会因省略 ai 而误清已显示配置。
  const aiInput = input.ai === undefined ? existing?.ai : input.ai;
  const aiResult = normalizeAiModelConfig(aiInput, existing?.ai, {
    requireKey: !existing?.ai?.hasKey,
  });
  ctx.errors.push(...aiResult.errors);
  ctx.errorDetails.push(...(aiResult.errorDetails || []));
  ctx.warnings.push(...aiResult.warnings);
  state.ai = aiResult.value;
}
