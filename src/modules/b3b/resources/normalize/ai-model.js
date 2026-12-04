/*
 * ai_model 资源分支（S4-5 从 src/resources.js 搬移）。
 * normalizeAiModelConfig 由 src/resources.js 经 deps 注入：ai-config/ 是 resources.js 的私有目录，
 * 本目录不直接引用它（分层「目录私有」规则）。
 */

export function applyAiModel(state, input, existing, ctx, deps) {
  const { normalizeAiModelConfig, SOURCE_SYNC_DEFAULT_INTERVAL } = deps;
  // AI 模型资源是一份上游连接配置，不保存文本内容、来源链接或访问密钥。
  state.content = '';
  state.sourceUrl = '';
  state.sourceAutoUpdate = false;
  state.sourceInterval = SOURCE_SYNC_DEFAULT_INTERVAL;
  state.accessToken = '';
  state.behavior = 'classical';
  state.format = 'text';
  state.interval = 86400;
  const aiResult = normalizeAiModelConfig(input.ai, existing?.ai, {
    requireKey: !existing?.ai?.hasKey,
  });
  ctx.errors.push(...aiResult.errors);
  ctx.errorDetails.push(...(aiResult.errorDetails || []));
  ctx.warnings.push(...aiResult.warnings);
  state.ai = aiResult.value;
}
