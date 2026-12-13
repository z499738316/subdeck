import { isTvboxMultiRepo, parseTvboxJson } from '../../tvbox/core/index.js';
import { resolveToolData } from '../data.js';
import { normalizeResourceInput } from '../resource-normalize.js';
import {
  liveIdentity,
  normalizeApiIdentity,
  normalizeLive,
  normalizeSite,
  resolveTargetResource,
  safeUrlForModel,
  siteIdentity,
  sourceSyncWarnings,
  tvboxStats,
} from './shared.js';

/** 工具数据 seam 视图（字段与 data.js 的注入契约一致，运行期原对象透传）。 */
type ToolDataSeam = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug?: (slug: string) => unknown;
};

/** 工具入参视图：模型参数按 unknown 接收，读取前保留 unknown。 */
type AdminTvboxArgs = {
  resource_id?: unknown;
  slug?: unknown;
  sites?: unknown;
  lives?: unknown;
  summary?: unknown;
  site_keys?: unknown;
  site_apis?: unknown;
  site_names?: unknown;
};

/** 站点视图：合并/删除只读取 key/name/api。 */
type TvboxSiteView = {
  key?: unknown;
  name?: unknown;
  api?: unknown;
  [key: string]: unknown;
};

/** 直播源视图：只读取 name/url。 */
type TvboxLiveView = {
  name?: unknown;
  url?: unknown;
  [key: string]: unknown;
};

/** TVBox 配置视图：只声明合并/删除涉及的三个顶层字段，其余原样保留。 */
type TvboxConfigView = {
  urls?: unknown;
  sites?: TvboxSiteView[];
  lives?: TvboxLiveView[];
  [key: string]: unknown;
};

/** 归一化并确认 sites/lives 为数组后的合并基配置。 */
type MergeConfigView = TvboxConfigView & { sites: TvboxSiteView[]; lives: TvboxLiveView[] };

/** 目标资源视图：读取既有 id/name/kind/revision/content。 */
type TargetView = {
  id?: unknown;
  name?: unknown;
  kind?: unknown;
  revision?: unknown;
  content?: unknown;
};

/** resolveTargetResource 为 JS seam（checkJs:false）：按运行期返回值收窄为资源视图。 */
const resolveTarget = resolveTargetResource as (
  args: unknown,
  ctx: unknown,
  data: unknown,
) => TargetView | null;

/** 工具上下文视图：提案只写 actions，当前资源/内容用于编辑器优先。 */
type ToolContextView = {
  currentResource?: { id?: unknown } | null;
  currentContent?: unknown;
  actions: ProposalAction[];
  data?: ToolDataSeam;
};

/** 提案动作视图：只声明响应/结果整备读取的字段。 */
type ProposalAction = {
  id?: unknown;
  stats?: unknown;
  warnings?: unknown;
  [key: string]: unknown;
};

/** normalizeResourceInput 归一值（与 b3b 归一结果同形）。 */
type NormalizedValue = ReturnType<typeof normalizeResourceInput>['value'];

type MergeLoadResult = { error: string } | { config: MergeConfigView };
type RemoveLoadResult = { error: string } | { target: TargetView; config: TvboxConfigView };
type MergeRequest = { error: string } | { rawSites: unknown[]; rawLives: unknown[] };

function loadMergeBaseConfig(
  args: AdminTvboxArgs,
  ctx: ToolContextView,
  target: TargetView,
): MergeLoadResult {
  let config: TvboxConfigView;
  try {
    // 当前资源以编辑器内容为准，保留用户尚未保存的改动。
    const baseContent =
      ctx?.currentResource?.id === target.id && typeof ctx.currentContent === 'string'
        ? ctx.currentContent
        : target.content;
    config = parseTvboxJson(baseContent, 'TVBox 配置');
  } catch (err) {
    // 异常对象边界：只读取既有 message 文案。
    return { error: `目标配置无法解析：${(err as { message?: unknown }).message}` };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { error: '目标配置不是 JSON 对象' };
  }
  if (Array.isArray(config.urls) && config.urls.length) {
    return {
      error: '目标是多仓索引（urls），不能直接合并站点；请先选择单仓 TVBox 源',
    };
  }
  if (config.sites !== undefined && !Array.isArray(config.sites)) {
    return { error: '目标配置的 sites 不是数组' };
  }
  if (config.lives !== undefined && !Array.isArray(config.lives)) {
    return { error: '目标配置的 lives 不是数组' };
  }
  if (!Array.isArray(config.sites)) config.sites = [];
  if (!Array.isArray(config.lives)) config.lives = [];
  // 边界：上面已按运行期校验确保 sites/lives 为数组（base 同样在此时才向下传递）。
  return { config: config as MergeConfigView };
}

function mergeSites(config: MergeConfigView, rawSites: unknown[]) {
  const errors: string[] = [];
  const usedKeys = new Set(
    config.sites
      .map((site) =>
        String(site?.key ?? '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  const existingSiteIds = new Set(config.sites.map(siteIdentity));
  const addedSites: { key: unknown; name: unknown; api: unknown }[] = [];
  const skippedSites: { name: unknown; api: unknown; reason: string }[] = [];
  for (const raw of rawSites) {
    const result = normalizeSite(raw, usedKeys);
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    // 边界：normalizeSite 成功分支必带 site（错误分支已在上一行 continue）。
    const site = result.site as TvboxSiteView;
    const identity = siteIdentity(site);
    if (existingSiteIds.has(identity)) {
      skippedSites.push({
        name: site.name,
        api: site.api,
        reason: '已存在相同 api/key/name',
      });
      continue;
    }
    existingSiteIds.add(identity);
    config.sites.push(site);
    addedSites.push({ key: site.key, name: site.name, api: site.api });
  }
  return { errors, addedSites, skippedSites };
}

function mergeLives(config: MergeConfigView, rawLives: unknown[]) {
  const errors: string[] = [];
  const existingLiveIds = new Set(config.lives.map(liveIdentity));
  const addedLives: { name: unknown; url: unknown }[] = [];
  const skippedLives: { name: unknown; reason: string }[] = [];
  for (const raw of rawLives) {
    const result = normalizeLive(raw);
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    // 边界：normalizeLive 成功分支必带 live（错误分支已在上一行 continue）。
    const live = result.live as TvboxLiveView;
    const identity = liveIdentity(live);
    if (existingLiveIds.has(identity)) {
      skippedLives.push({ name: live.name, reason: '已存在相同 url/name' });
      continue;
    }
    existingLiveIds.add(identity);
    config.lives.push(live);
    addedLives.push({ name: live.name, url: live.url });
  }
  return { errors, addedLives, skippedLives };
}

function buildMergeAction(
  args: AdminTvboxArgs,
  ctx: ToolContextView,
  target: TargetView,
  merged: {
    value: NormalizedValue;
    warnings: string[];
    addedSites: { key: unknown; name: unknown; api: unknown }[];
    addedLives: { name: unknown; url: unknown }[];
    skippedSites: { name: unknown; api: unknown; reason: string }[];
    skippedLives: { name: unknown; reason: string }[];
  },
) {
  const { value, warnings, addedSites, addedLives, skippedSites, skippedLives } = merged;
  return {
    id: `action-${ctx.actions.length + 1}`,
    type: 'update',
    summary: String(args.summary ?? `向「${target.name}」合并 ${addedSites.length} 个站点`).slice(
      0,
      300,
    ),
    resourceId: target.id,
    name: value.name,
    slug: value.slug,
    kind: target.kind,
    revision: target.revision,
    content: value.content,
    stats: tvboxStats(value.content),
    merge: {
      addedSites,
      addedLives,
      skippedSites: skippedSites.slice(0, 30),
      skippedLives: skippedLives.slice(0, 30),
    },
    warnings: warnings.slice(0, 30),
  };
}

function parseMergeRequest(args: AdminTvboxArgs): MergeRequest {
  const rawSites: unknown[] = Array.isArray(args.sites) ? args.sites : [];
  const rawLives: unknown[] = Array.isArray(args.lives) ? args.lives : [];
  if (!rawSites.length && !rawLives.length) {
    return { error: 'sites 和 lives 至少提供一个' };
  }
  if (rawSites.length > 100) {
    return { error: '一次最多合并 100 个站点，请分批处理' };
  }
  if (rawLives.length > 50) {
    return { error: '一次最多合并 50 个直播源，请分批处理' };
  }
  return { rawSites, rawLives };
}

function buildMergeResponse(
  action: ProposalAction,
  target: TargetView,
  merged: {
    addedSites: { key: unknown; name: unknown; api: unknown }[];
    addedLives: { name: unknown; url: unknown }[];
    skippedSites: { name: unknown; api: unknown; reason: string }[];
    skippedLives: { name: unknown; reason: string }[];
  },
  errors: string[],
) {
  const { addedSites, addedLives, skippedSites, skippedLives } = merged;
  return {
    ok: true,
    actionId: action.id,
    message: '已生成合并提案，等待用户确认；不要声称已经保存。',
    target: {
      id: target.id,
      name: target.name,
      revision: target.revision,
      stats: action.stats,
    },
    added: { sites: addedSites.length, lives: addedLives.length },
    skipped: { sites: skippedSites.length, lives: skippedLives.length },
    addedSites,
    addedLives,
    skippedSites,
    skippedLives,
    errors,
    warnings: action.warnings,
  };
}

export function toolProposeMergeTvboxSites(args: unknown, ctx: unknown) {
  // 边界：args/ctx 由执行器按工具契约提供（args 为 JSON 对象或空对象，ctx 由 createAiToolContext 构造）。
  const options = args as AdminTvboxArgs;
  const context = ctx as ToolContextView;
  const data = resolveToolData(context);
  const target = resolveTarget(options, context, data);
  if (!target)
    return { ok: false, error: '找不到目标 TVBox 源，请先调用 list_tvbox_resources 确认 id' };
  if (target.kind !== 'tvbox_json') {
    return { ok: false, error: `资源「${target.name}」不是 TVBox 源（${target.kind}）` };
  }

  const request = parseMergeRequest(options);
  if ('error' in request) return { ok: false, error: request.error };
  const { rawSites, rawLives } = request;

  const loaded = loadMergeBaseConfig(options, context, target);
  if ('error' in loaded) return { ok: false, error: loaded.error };
  const { config } = loaded;

  const sites = mergeSites(config, rawSites);
  const lives = mergeLives(config, rawLives);
  const errors = [...sites.errors, ...lives.errors];
  const merged = {
    addedSites: sites.addedSites,
    addedLives: lives.addedLives,
    skippedSites: sites.skippedSites,
    skippedLives: lives.skippedLives,
  };
  if (!merged.addedSites.length && !merged.addedLives.length) {
    return {
      ok: false,
      error: errors[0] || '所有站点和直播源都已存在，没有可新增的内容',
      errors,
      ...merged,
    };
  }

  const content = `${JSON.stringify(config, null, 2)}\n`;
  const {
    errors: normalizeErrors,
    warnings,
    value,
  } = normalizeResourceInput({ content }, target, data);
  if (normalizeErrors.length) {
    return { ok: false, errors: normalizeErrors, warnings, error: normalizeErrors[0] };
  }
  warnings.push(...sourceSyncWarnings(target));

  const action = buildMergeAction(options, context, target, { ...merged, value, warnings });
  context.actions.push(action);
  return buildMergeResponse(action, target, merged, errors);
}

function collectRemoveInputs(args: AdminTvboxArgs) {
  const siteKeys = new Set(
    (Array.isArray(args.site_keys) ? args.site_keys : []).map((key) => String(key)),
  );
  const siteApis = new Set(
    (Array.isArray(args.site_apis) ? args.site_apis : []).map((api) => normalizeApiIdentity(api)),
  );
  const siteNames = new Set(
    (Array.isArray(args.site_names) ? args.site_names : []).map((name) => String(name).trim()),
  );
  return { siteKeys, siteApis, siteNames };
}

function matchSitesForRemoval(
  sites: TvboxSiteView[],
  {
    siteKeys,
    siteApis,
    siteNames,
  }: { siteKeys: Set<string>; siteApis: Set<string>; siteNames: Set<string> },
) {
  const removed: { key: string; name: string; api: unknown }[] = [];
  const remaining: TvboxSiteView[] = [];
  for (const site of sites) {
    const key = String(site?.key || '');
    const api = normalizeApiIdentity(site?.api);
    const name = String(site?.name || '').trim();
    const matched =
      (key && siteKeys.has(key)) || (api && siteApis.has(api)) || (name && siteNames.has(name));
    if (matched) {
      removed.push({ key, name, api: safeUrlForModel(site?.api) });
    } else {
      remaining.push(site);
    }
  }
  return { removed, remaining };
}

function buildRemoveAction(
  args: AdminTvboxArgs,
  ctx: ToolContextView,
  target: TargetView,
  {
    value,
    warnings,
    removed,
    sites,
    remaining,
  }: {
    value: NormalizedValue;
    warnings: string[];
    removed: { key: string; name: string; api: unknown }[];
    sites: TvboxSiteView[];
    remaining: TvboxSiteView[];
  },
) {
  return {
    id: `action-${ctx.actions.length + 1}`,
    type: 'update',
    summary: String(
      args.summary ??
        `删除 ${removed.length} 个站点（原 ${sites.length} 个，剩余 ${remaining.length} 个）`,
    ).slice(0, 300),
    resourceId: target.id,
    name: value.name,
    slug: value.slug,
    kind: target.kind,
    revision: target.revision,
    content: value.content,
    stats: tvboxStats(value.content),
    warnings: warnings.slice(0, 30),
  };
}

function loadRemoveConfig(
  args: AdminTvboxArgs,
  ctx: ToolContextView,
  data: ToolDataSeam,
): RemoveLoadResult {
  const target = resolveTarget(args, ctx, data);
  if (!target) {
    return { error: '找不到目标 TVBox 源，请先调用 list_resources 确认 id' };
  }
  if (target.kind !== 'tvbox_json') {
    return { error: `资源「${target.name}」不是 TVBox 源（${target.kind}）` };
  }
  const fromEditor =
    ctx?.currentResource?.id === target.id && typeof ctx.currentContent === 'string';
  const content = fromEditor ? (ctx.currentContent as string) : String(target.content || '');
  let config: TvboxConfigView;
  try {
    config = parseTvboxJson(content, 'TVBox 配置');
  } catch (err) {
    // 异常对象边界：parseTvboxJson 抛 HttpError，只读取既有 message 文案。
    return { error: (err as { message: string }).message };
  }
  if (isTvboxMultiRepo(config)) {
    return { error: '这是多仓索引，不能按站点删除；请对具体的子源 TVBox 资源配置操作' };
  }
  return { target, config };
}

function buildRemoveResponse(
  action: ProposalAction,
  target: TargetView,
  removed: { key: string; name: string; api: unknown }[],
  remaining: TvboxSiteView[],
) {
  return {
    ok: true,
    actionId: action.id,
    message: '已生成删除提案，等待用户确认；不要声称已经保存。',
    target: {
      id: target.id,
      name: target.name,
      revision: target.revision,
    },
    removed: removed.slice(0, 50),
    removedCount: removed.length,
    remainingSites: remaining.length,
    warnings: action.warnings,
  };
}

export function toolProposeRemoveTvboxSites(args: unknown, ctx: unknown) {
  // 边界：args/ctx 由执行器按工具契约提供（args 为 JSON 对象或空对象，ctx 由 createAiToolContext 构造）。
  const options = args as AdminTvboxArgs;
  const context = ctx as ToolContextView;
  const data = resolveToolData(context);
  const loaded = loadRemoveConfig(options, context, data);
  if ('error' in loaded) return { ok: false, error: loaded.error };
  const { target, config } = loaded;
  const inputs = collectRemoveInputs(options);
  const { siteKeys, siteApis, siteNames } = inputs;
  if (!siteKeys.size && !siteApis.size && !siteNames.size) {
    return { ok: false, error: '请提供 site_keys、site_apis 或 site_names' };
  }

  const sites: TvboxSiteView[] = Array.isArray(config.sites) ? config.sites : [];
  const { removed, remaining } = matchSitesForRemoval(sites, inputs);
  if (!removed.length) {
    return {
      ok: false,
      error: '没有匹配到任何站点；请先用 inspect_tvbox_resource 确认站点 key 或 api',
    };
  }
  if (!remaining.length) {
    return {
      ok: false,
      error: '不能删除全部站点；如果用户想放弃整个源，应改为删除资源',
    };
  }

  config.sites = remaining;
  const nextContent = `${JSON.stringify(config, null, 2)}\n`;
  const { errors, warnings, value } = normalizeResourceInput(
    { content: nextContent },
    target,
    data,
  );
  if (errors.length) {
    return { ok: false, errors, warnings, error: errors[0] };
  }
  warnings.push(...sourceSyncWarnings(target));
  if (!siteKeys.size && !siteApis.size) {
    warnings.push('本次只按站点名称匹配；若存在重名站点，可能同时删除多个，请核对提案内容');
  }

  const action = buildRemoveAction(options, context, target, {
    value,
    warnings,
    removed,
    sites,
    remaining,
  });
  context.actions.push(action);
  return buildRemoveResponse(action, target, removed, remaining);
}
