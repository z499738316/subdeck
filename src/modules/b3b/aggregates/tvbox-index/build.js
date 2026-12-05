/*
 * buildTvboxIndex 实现（S4-7 从 src/tvbox-aggregates.js 搬移）。保持同步；
 * 公开入口由 src/tvbox-aggregates.js 原名再导出，本目录只允许该文件引用。
 */
import { HttpError } from '../../../../infra/errors.js';
import { normalizeTvboxSpec } from '../../../tvbox/core/index.js';
import { addEntry, createIndexContext } from './entries.js';
import { addIndexResource } from './resources.js';

/**
 * 生成 TVBox 多仓索引。只读取本地资源，不访问任何上游地址。
 *
 * @returns {{ config: { urls: Array<{ name: string, url: string }> }, entries: Array<object>, stats: object, warnings: string[], sourceErrors: object[], sources: object[] }}
 */
export function buildTvboxIndex(
  spec,
  { resolveResource, publicBaseUrl = '', aggregate = null } = {},
) {
  const normalized = normalizeTvboxSpec(spec);
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      warnings: normalized.warnings,
    });
  }

  const ctx = createIndexContext(normalized, resolveResource, publicBaseUrl, aggregate);
  for (const id of ctx.value.customResourceIds) {
    addIndexResource(ctx, id);
  }

  addLegacySources(ctx);

  if (ctx.value.custom) {
    ctx.warnings.push('内联自定义配置无法转换为多仓地址，已跳过');
  }

  for (const error of ctx.sourceErrors) {
    ctx.warnings.push(`${error.name}：${error.message}`);
  }

  return finishIndex(ctx);
}

/*
 * 旧版聚合允许直接在聚合里填写远程地址。字段已从界面移除，但已有配置
 * 仍然原样输出，避免升级后公开链接少源。
 */
function addLegacySources(ctx) {
  for (const source of ctx.value.sources) {
    if (!source.enabled) continue;
    if (
      addEntry(ctx, source.name, source.url, {
        kind: 'remote',
        resourceName: '',
        multiRepo: false,
      })
    ) {
      ctx.sources.push({
        name: source.name,
        kind: 'remote',
        enabled: true,
        multiRepo: false,
        urls: 1,
        bytes: 0,
      });
    }
  }
}

function finishIndex(ctx) {
  const { entries, warnings, sourceErrors, sources, counts } = ctx;
  if (!entries.length) {
    const message = sourceErrors.length ? '没有可用的 TVBox 多仓地址' : '没有启用中的 TVBox 源';
    throw new HttpError(502, message, {
      errors: [message, ...sourceErrors.map((error) => `${error.name}：${error.message}`)],
      warnings,
      sourceErrors,
    });
  }

  const config = {
    urls: entries.map((entry) => ({ name: entry.name, url: entry.url })),
  };
  const body = JSON.stringify(config);
  const stats = {
    sources: sources.length,
    resources: counts.selectedResources,
    enabledResources: counts.enabledResources,
    singleResources: counts.singleResources,
    multiRepoResources: counts.multiRepoResources,
    multiRepoChildren: counts.multiRepoChildren,
    urls: entries.length,
    bytes: Buffer.byteLength(body, 'utf8'),
    sourceErrors: sourceErrors.length,
  };

  return { config, body, entries, stats, warnings, sourceErrors, sources };
}
