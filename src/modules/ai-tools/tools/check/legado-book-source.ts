import { resolveToolIo } from '../../io.js';
import { clampInt, toolError } from '../fetch.js';
import { legadoRuleUnsupported } from '../html.js';
import { runSearchStage } from './legado-search.js';
import { runContentStage, runDetailStage, runTocStage } from './legado-stages.js';
import { buildLegadoResult, createLegadoState, unsupportedLegadoResult } from './legado-state.js';
import type { ToolContextView } from '../shared.js';

export async function toolTestLegadoBookSource(args: unknown, ctx: unknown) {
  // 边界：模型参数与执行器 ctx 由工具契约提供；按既有字段读取（同 base）。
  const view = args as { book_source?: unknown; keyword?: unknown; max_items?: unknown };
  let source: unknown = view.book_source;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return toolError('invalid_arguments', 'book_source 不是合法 JSON');
    }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return toolError('invalid_arguments', 'book_source 必须是单个书源对象');
  }
  const keyword = String(view.keyword || '测试').trim();
  const maxItems = clampInt(view.max_items, 1, 20, 5);
  // 边界：上一行已确认 source 为普通对象；按书源视图读取（同 base）。
  const sourceView = source as Parameters<typeof createLegadoState>[0];
  const state = createLegadoState(sourceView, keyword, maxItems);
  const io = resolveToolIo(ctx as ToolContextView);

  const searchUrlTemplate = String(sourceView.searchUrl || '').trim();
  if (!searchUrlTemplate) {
    return toolError('invalid_arguments', '书源缺少 searchUrl');
  }
  if (legadoRuleUnsupported(searchUrlTemplate)) {
    return toolError('unsupported_rule', 'searchUrl 使用了 @js 等不支持的规则');
  }

  await runSearchStage(state, searchUrlTemplate, io);
  if (state.unsupportedRule) return unsupportedLegadoResult(state);

  await runDetailStage(state, io);
  await runTocStage(state, io);
  if (state.earlyUnsupported) return unsupportedLegadoResult(state);
  await runContentStage(state, io);
  if (state.earlyUnsupported) return unsupportedLegadoResult(state);

  return buildLegadoResult(state);
}
