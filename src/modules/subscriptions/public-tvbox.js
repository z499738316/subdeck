import { buildTvboxAggregateBody, buildTvboxMergedBody } from '../../tvbox-aggregates.js';
import { findAggregateBySlugAndKind } from '../../aggregates.js';
import { sendPublicContent } from '../../http/public-content.js';
import { getPublicAggregate } from './public-access.js';

/*
 * `/tvbox/<slug>.json` 公开响应（多仓默认、`format=single` 单仓）。
 *
 * 合并/多仓生成与缓存统计保留根级 src/tvbox-aggregates.js；这里只负责
 * 聚合优先、鉴权失败不回落资源与响应头。
 */
export function createPublicTvboxHandlers(deps) {
  async function sendTvboxAggregateContent(req, res, aggregate, query) {
    const wantSingle = String(query.get('format') || '').toLowerCase() === 'single';
    try {
      if (wantSingle) {
        await sendTvboxSingle(req, res, aggregate);
        return;
      }
      await sendTvboxMulti(req, res, aggregate, deps.publicBaseFor);
    } catch (err) {
      deps.logError(`[tvbox-aggregate] 「${aggregate.name}」生成失败:`, err.message);
      deps.sendText(res, 502, 'TVBox Aggregate Unavailable');
    }
  }

  async function serveTvboxAggregate(req, res, slug, query) {
    const aggregate = findAggregateBySlugAndKind(slug, 'tvbox');
    if (!aggregate) return false;
    const wantSingle = String(query.get('format') || '').toLowerCase() === 'single';
    deps.setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
      variant: wantSingle ? 'tvbox-single' : 'tvbox-multi',
    });
    const allowed = getPublicAggregate(req, slug, query, 'tvbox');
    if (!allowed) {
      deps.sendText(res, 404, 'Not Found');
      return true;
    }
    await sendTvboxAggregateContent(req, res, allowed, query);
    return true;
  }

  return { sendTvboxAggregateContent, serveTvboxAggregate };
}

async function sendTvboxSingle(req, res, aggregate) {
  /*
   * 兼容单仓：部分只识别 sites、lives 的旧客户端不解析多仓 urls。
   */
  const merged = await buildTvboxMergedBody(aggregate);
  const headers = {
    'Last-Modified': new Date(merged.cachedAt || aggregate.updatedAt).toUTCString(),
    'X-SubDeck-Mode': 'tvbox-single',
    'X-SubDeck-Cache': merged.cache || 'fresh',
    'X-SubDeck-Sites': String(merged.stats?.sites ?? 0),
    'X-SubDeck-Lives': String(merged.stats?.lives ?? 0),
  };
  if (merged.stale) headers.Warning = '110 - "Response is Stale"';
  if (merged.sourceErrors && merged.sourceErrors.length) {
    headers['X-SubDeck-Partial'] = '1';
  }
  sendPublicContent(req, res, merged.body, 'application/json; charset=utf-8', headers);
}

async function sendTvboxMulti(req, res, aggregate, publicBaseFor) {
  const result = await buildTvboxAggregateBody(aggregate, {
    publicBaseUrl: publicBaseFor(req),
  });
  const headers = {
    'Last-Modified': new Date(result.cachedAt || aggregate.updatedAt).toUTCString(),
    'X-SubDeck-Mode': 'tvbox-multi-repo',
    'X-SubDeck-Cache': result.cache || 'fresh',
  };
  if (result.stats?.urls !== undefined) {
    headers['X-SubDeck-Urls'] = String(result.stats.urls);
  } else {
    // 命中缓存时没有构建统计，从体积很小的多仓索引里直接取条目数。
    try {
      const urls = JSON.parse(result.body)?.urls;
      if (Array.isArray(urls)) headers['X-SubDeck-Urls'] = String(urls.length);
    } catch {
      /* 缓存内容损坏时交给正常响应；下次重建会覆盖 */
    }
  }
  if (result.stale) headers.Warning = '110 - "Response is Stale"';
  if (result.sourceErrors && result.sourceErrors.length) {
    headers['X-SubDeck-Partial'] = '1';
  }
  sendPublicContent(req, res, result.body, 'application/json; charset=utf-8', headers);
}
