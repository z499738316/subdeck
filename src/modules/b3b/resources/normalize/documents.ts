/*
 * 文档类资源分支（S4-5 从 src/resources.js 搬移）：书源合集、订阅清单、Legado 规则
 * （净化 / 目录）、代理规则。前三类固定 classical / text / 86400；解析异常的 message 进入 errors。
 */
import { parseBookSourceDocument, stringifyBookSources } from '../../../legado/core/index.js';
import { parseLegadoRuleDocument } from '../../../legado/rules/index.js';

import { stringifyLegadoRules } from '../../../legado/rules/merge.js';
import { normalizeOpmlContent } from '../../../../shared/opml.js';
import { analyzeProxyRules, normalizeRuleProviderYaml } from '../../../proxy/service.js';
import type { NormalizeContext, NormalizeExistingLike, NormalizeState } from './fields.js';

export function applyBookSource(state: NormalizeState, { errors, warnings }: NormalizeContext) {
  state.behavior = 'classical';
  state.format = 'text';
  state.interval = 86400;
  if (state.content.trim()) {
    try {
      const parsed = parseBookSourceDocument(state.content, `书源「${state.name || '未命名'}」`);
      errors.push(...parsed.errors);
      warnings.push(...parsed.warnings);
      // 统一保存为 JSON 数组，公开订阅和聚合输出可直接被 Legado 导入。
      state.content = stringifyBookSources(parsed.items);
    } catch (err) {
      const error = err as { message: string };
      errors.push(error.message);
    }
  }
}

export function applyOpml(
  state: NormalizeState,
  existing: NormalizeExistingLike | null | undefined,
  { errors, errorDetails, warnings }: NormalizeContext,
) {
  state.behavior = 'classical';
  state.format = 'text';
  state.interval = 86400;
  if (state.content.trim()) {
    const result = normalizeOpmlContent(state.content, { fallbackTitle: state.name });
    errors.push(...result.errors);
    errorDetails.push(...(result.errorDetails || []));
    warnings.push(...result.warnings);
    if (result.value) state.content = result.value;
  } else if (existing) {
    // 已存在的清单被清空时拒绝保存；新建资源允许空内容以便进入编辑器。
    errors.push('订阅清单至少需要 1 个 feed');
    errorDetails.push({ field: 'feeds', message: '订阅清单至少需要 1 个 feed' });
  }
}

export function applyLegadoRules(state: NormalizeState, { errors, warnings }: NormalizeContext) {
  state.behavior = 'classical';
  state.format = 'text';
  state.interval = 86400;
  if (state.content.trim()) {
    try {
      const parsed = parseLegadoRuleDocument(state.content, state.ruleType);
      errors.push(...parsed.errors);
      warnings.push(...parsed.warnings);
      // 统一保存为带唯一 ID 的 JSON 数组，公开订阅和聚合输出可直接导入。
      state.content = stringifyLegadoRules(parsed.items);
    } catch (err) {
      const error = err as { message: string };
      errors.push(error.message);
    }
  }
}

export function applyProxyRules(state: NormalizeState, { errors, warnings }: NormalizeContext) {
  // 第三方 rule-provider 常直接给 YAML payload。编辑器统一保存逐行内容，
  // 输出时再按 format 生成 text / YAML，避免公开内容被二次包裹成非法 YAML。
  const yamlResult = normalizeRuleProviderYaml(state.content);
  if (yamlResult.converted) {
    state.content = yamlResult.content;
    warnings.push(`已将 YAML 规则集转换为逐行格式（${yamlResult.rules} 条规则）`);
  } else if (yamlResult.detected) {
    warnings.push('检测到 YAML 规则集，但没有解析出规则，请检查 payload / rules 列表');
  }
  const analysis = analyzeProxyRules(state.content, {
    behavior: state.behavior,
    format: state.format,
  });
  errors.push(...analysis.errors);
  warnings.push(...analysis.warnings);
}
