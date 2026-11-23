import { findAggregateBySlugAndKind } from '../../aggregates.js';
import {
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
  normalizeRuleType,
} from '../../legado-rules.js';
import {
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_SING_BOX,
  normalizeStrategy,
} from '../rule-formats/service.js';
import { getPublicAggregate } from './public-access.js';
import { createPublicBookSourceHandlers } from './public-booksource.js';
import { createPublicContentHandlers } from './public-content.js';
import { createPublicFamilyHandlers } from './public-family.js';
import { createPublicResourceHandlers } from './public-resource.js';
import { createPublicRulesHandlers } from './public-rules.js';
import { createPublicTvboxHandlers } from './public-tvbox.js';

/*
 * 公开订阅端点装配（13 条路径 / 8 家族）。
 *
 * 匹配顺序必须与迁移前一致：status → profile → sub .yaml → sub → rules proxy
 * 格式 → rules proxy .list → replacerule → tocurle → tvbox → booksource → opml → raw。
 * 聚合优先/回落、鉴权失败不回落、OPML/raw 忽略聚合等判定都保留在这里；
 * 领域渲染、Sub-Store adapter 与访问日志能力全部复用既有单一实现。
 */
export function createSubscriptionsPublicRoutes(deps) {
  const handlers = {
    ...createPublicContentHandlers(deps),
    ...createPublicRulesHandlers(deps),
    ...createPublicTvboxHandlers(deps),
    ...createPublicBookSourceHandlers(deps),
    ...createPublicFamilyHandlers(deps),
    ...createPublicResourceHandlers(deps),
  };
  const ctx = { ...deps, ...handlers };
  return {
    handlePublic: (req, res, pathname, query) => handlePublic(ctx, req, res, pathname, query),
  };
}

async function handlePublic(ctx, req, res, pathname, query) {
  let match;
  if ((match = pathname.match(/^\/status\/([A-Za-z0-9._-]+)$/))) {
    await ctx.handlePublicFamilyStatus(req, res, match[1], query);
    return true;
  }
  if ((match = pathname.match(/^\/profile\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await ctx.handlePublicProfile(req, res, match[1], query);
    return true;
  }
  if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)\.yaml$/))) {
    await ctx.handlePublicAggregate(req, res, match[1], query);
    return true;
  }
  if ((match = pathname.match(/^\/sub\/([A-Za-z0-9._-]+)$/))) {
    await ctx.handlePublicAggregateFormat(req, res, match[1], query);
    return true;
  }
  if (
    (match = pathname.match(/^\/rules\/proxy\/([A-Za-z0-9._-]+)\.(sing-box\.json|adguard\.txt)$/))
  ) {
    const format = match[2] === 'sing-box.json' ? RULE_FORMAT_SING_BOX : RULE_FORMAT_ADGUARD;
    return handleRulesProxyFormatRoute(ctx, req, res, match[1], format, query);
  }
  if ((match = pathname.match(/^\/rules\/proxy\/([A-Za-z0-9._-]+)\.list$/))) {
    return handleRulesListRoute(ctx, req, res, match[1], query);
  }
  if ((match = pathname.match(/^\/rules\/replacerule\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleLegadoRuleRoute(ctx, req, res, match[1], query, {
      kind: 'replacerule',
      ruleType: LEGADO_RULE_TYPE_REPLACE,
    });
  }
  if ((match = pathname.match(/^\/rules\/tocrule\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleLegadoRuleRoute(ctx, req, res, match[1], query, {
      kind: 'tocrule',
      ruleType: LEGADO_RULE_TYPE_TOC,
    });
  }
  if ((match = pathname.match(/^\/tvbox\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleTvboxRoute(ctx, req, res, match[1], query);
  }
  if ((match = pathname.match(/^\/booksource\/([A-Za-z0-9._-]+)\.json$/))) {
    return handleBookSourceRoute(ctx, req, res, match[1], query);
  }
  if ((match = pathname.match(/^\/opml\/([A-Za-z0-9._-]+)\.xml$/))) {
    return handleOpmlRoute(ctx, req, res, match[1], query);
  }
  if ((match = pathname.match(/^\/raw\/([A-Za-z0-9._-]+)\.txt$/))) {
    return handleRawRoute(ctx, req, res, match[1], query);
  }
  return false;
}

async function handleRulesProxyFormatRoute(ctx, req, res, slug, format, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'rules',
    targetType: 'aggregate',
    slug,
    variant: format,
  });
  const strategy = normalizeStrategy(query.get('strategy'));
  const aggregate = findAggregateBySlugAndKind(slug, 'rules');
  if (aggregate && normalizeRuleType(aggregate.config?.ruleType) === RULE_TYPE_PROXY) {
    ctx.setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
    });
    const allowed = getPublicAggregate(req, slug, query, 'rules');
    if (!allowed) {
      ctx.sendText(res, 404, 'Not Found');
      return true;
    }
    ctx.sendRuleFormatContent(req, res, { aggregate: allowed, format, strategy });
    return true;
  }
  ctx.setAccessContext(res, { targetType: 'resource' });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'rules',
    expectedRuleType: RULE_TYPE_PROXY,
    ruleFormatRoute: format,
    ruleFormatStrategy: strategy,
    query,
  });
}

async function handleRulesListRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'rules',
    targetType: 'aggregate',
    slug,
    variant: 'list',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'rules');
  // 代理规则聚合与资源统一使用 /rules/proxy/<slug>.list。
  if (aggregate && normalizeRuleType(aggregate.config?.ruleType) === RULE_TYPE_PROXY) {
    ctx.setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
    });
    const allowed = getPublicAggregate(req, slug, query, 'rules');
    if (!allowed) {
      ctx.sendText(res, 404, 'Not Found');
      return true;
    }
    await ctx.sendRulesAggregateContent(req, res, allowed);
    return true;
  }
  ctx.setAccessContext(res, { targetType: 'resource' });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'rules',
    expectedRuleType: RULE_TYPE_PROXY,
    query,
  });
}

async function handleLegadoRuleRoute(ctx, req, res, slug, query, { kind, ruleType }) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind,
    targetType: 'aggregate',
    slug,
    variant: 'json',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'rules');
  if (aggregate && normalizeRuleType(aggregate.config?.ruleType) === ruleType) {
    ctx.setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
    });
    const allowed = getPublicAggregate(req, slug, query, 'rules');
    if (!allowed) {
      ctx.sendText(res, 404, 'Not Found');
      return true;
    }
    await ctx.sendRulesAggregateContent(req, res, allowed);
    return true;
  }
  ctx.setAccessContext(res, { targetType: 'resource', variant: 'json' });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'rules',
    expectedRuleType: ruleType,
    query,
  });
}

async function handleTvboxRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'tvbox',
    targetType: 'aggregate',
    slug,
    variant:
      String(query.get('format') || '').toLowerCase() === 'single' ? 'tvbox-single' : 'tvbox-multi',
  });
  if (await ctx.serveTvboxAggregate(req, res, slug, query)) return true;
  ctx.setAccessContext(res, { targetType: 'resource', variant: 'source' });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'tvbox_json',
    tvboxRoute: true,
    query,
  });
}

async function handleBookSourceRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'booksource',
    targetType: 'aggregate',
    slug,
    variant: 'json',
  });
  const aggregate = findAggregateBySlugAndKind(slug, 'book_source');
  if (aggregate) {
    ctx.setAccessContext(res, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
    });
    const allowed = getPublicAggregate(req, slug, query, 'book_source');
    if (!allowed) {
      ctx.sendText(res, 404, 'Not Found');
      return true;
    }
    await ctx.sendBookSourceAggregateContent(req, res, allowed);
    return true;
  }
  ctx.setAccessContext(res, { targetType: 'resource', variant: 'source' });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'legado_book_source',
    query,
  });
}

async function handleOpmlRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'opml',
    targetType: 'resource',
    slug,
    variant: 'xml',
  });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'opml',
    query,
  });
}

async function handleRawRoute(ctx, req, res, slug, query) {
  ctx.trackAccess(req, res);
  ctx.setAccessContext(res, {
    kind: 'raw',
    targetType: 'resource',
    slug,
  });
  return ctx.serveResourceContent(req, res, {
    slug,
    expectedKind: 'raw',
    query,
  });
}
