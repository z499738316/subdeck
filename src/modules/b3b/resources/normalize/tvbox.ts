/*
 * tvbox_json 资源分支（S4-5 从 src/resources.js 搬移）：JSON 结构校验、宽松解析后重写、
 * 多仓索引（urls）子地址归一化、单仓相对路径按来源地址转绝对地址。
 * 继续调用 src/tvbox.js 的同一组导出，参数不变；保存时不做私网过滤（按现状）。
 */
import {
  collectTvboxWarnings,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
  resolveRelativeTvboxUrls,
} from '../../../tvbox/core/index.js';
import type { NormalizeContext, NormalizeState } from './fields.js';

function applyMultiRepo(
  state: NormalizeState,
  parsed: Record<string, unknown>,
  { errors, warnings }: NormalizeContext,
) {
  /*
   * 多仓索引可以直接保存为 TVBox 源；TVBox 聚合勾选该资源后，
   * 会把 urls 展开成多仓索引输出。相对子地址按来源链接解析。
   */
  const childWarnings: never[] = [];
  const urls = normalizeTvboxMultiRepoUrls(parsed.urls, {
    baseUrl: state.sourceUrl,
    label: `TVBox 多仓「${state.name}」`,
    warnings: childWarnings,
  });
  warnings.push(...childWarnings);
  if (!urls.length) {
    errors.push('TVBox 多仓中没有可用的单资源地址');
  } else {
    parsed.urls = urls;
    state.content = `${JSON.stringify(parsed, null, 2)}\n`;
    warnings.push(`TVBox 多仓包含 ${urls.length} 个单资源，聚合输出时会展开为 urls`);
  }
}

function applySingleRepo(
  state: NormalizeState,
  parsed: Record<string, unknown>,
  { errors, warnings }: NormalizeContext,
) {
  if (parsed.sites !== undefined && !Array.isArray(parsed.sites)) {
    errors.push('sites 字段必须是数组');
  }
  if (parsed.lives !== undefined && !Array.isArray(parsed.lives)) {
    errors.push('lives 字段必须是数组');
  }
  if (!parsed.sites && !parsed.lives) {
    warnings.push('配置中既没有 sites 也没有 lives，TVBox 客户端可能无法加载任何内容');
  }
  collectTvboxWarnings(parsed, `TVBox 配置「${state.name || '未命名'}」`, warnings);
  if (state.sourceUrl) {
    /*
     * 配置被重新托管后，客户端会以 Sub-Deck 地址解析相对路径，
     * 原站的 py/js/json/jar/logo 等文件并不在这里。保存时按来源
     * 地址转成绝对路径，公开链接和 TVBox 聚合才能正常加载。
     */
    const resolvedCount = resolveRelativeTvboxUrls(parsed, state.sourceUrl);
    if (resolvedCount) {
      state.content = `${JSON.stringify(parsed, null, 2)}\n`;
      warnings.push(`已将 ${resolvedCount} 个相对资源路径按来源地址转换为绝对地址`);
    }
  }
}

function checkTvboxConfig(
  state: NormalizeState,
  parsed: Record<string, unknown>,
  ctx: NormalizeContext,
) {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    ctx.errors.push('TVBox 配置必须是一个 JSON 对象');
  } else if (parsed.urls !== undefined && !Array.isArray(parsed.urls)) {
    ctx.errors.push('urls 字段必须是数组');
  } else if (Array.isArray(parsed.urls) && parsed.urls.length) {
    applyMultiRepo(state, parsed, ctx);
  } else {
    applySingleRepo(state, parsed, ctx);
  }
}

/** 调用方已确认 kind 为 tvbox_json 且内容非空。 */
export function applyTvbox(state: NormalizeState, ctx: NormalizeContext) {
  let parsed = null;
  let needsNormalize = false;
  try {
    try {
      JSON.parse(state.content);
    } catch {
      // 宽松解析只用于兼容字符串内未转义的控制字符与整行注释；
      // 能解析时保留用户原来的排版，不主动重写内容。
      needsNormalize = true;
    }
    parsed = parseTvboxJson(state.content, 'TVBox 配置');
    checkTvboxConfig(state, parsed, ctx);
  } catch (err) {
    const error = err as { message?: string } | null | undefined;
    ctx.errors.push(`JSON 解析失败：${error?.message}`);
  }
  if (needsNormalize && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    // 原始内容无法被标准 JSON.parse 接受，保存前统一转成合法 JSON，
    // 避免公开地址继续输出带未转义控制字符的内容。
    state.content = `${JSON.stringify(parsed, null, 2)}\n`;
  }
}
