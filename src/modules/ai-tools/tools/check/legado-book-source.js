import { resolveToolIo } from '../../io.js';
import { clampInt, toolError } from '../fetch.js';
import { legadoRuleUnsupported } from '../html.js';
import { runSearchStage } from './legado-search.js';
import { runContentStage, runDetailStage, runTocStage } from './legado-stages.js';
import { buildLegadoResult, createLegadoState, unsupportedLegadoResult } from './legado-state.js';

export async function toolTestLegadoBookSource(args, ctx) {
  let source = args.book_source;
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
  const keyword = String(args.keyword || '测试').trim();
  const maxItems = clampInt(args.max_items, 1, 20, 5);
  const state = createLegadoState(source, keyword, maxItems);
  const io = resolveToolIo(ctx);

  const searchUrlTemplate = String(source.searchUrl || '').trim();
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
