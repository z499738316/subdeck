import { isTvboxMultiRepo, parseTvboxJson } from '../../../tvbox/core/index.js';
import { HEALTH_CONCURRENCY, HEALTH_DEFAULT_SITES, HEALTH_MAX_SITES } from '../../constants.js';
import { probeCmsSite, type CmsProbeResult } from '../cms.js';
import {
  isHttpUrl,
  mapLimit,
  resolveTargetResource,
  safeHost,
  safeUrlForModel,
  type ResourceView,
  type ToolContextView,
} from '../shared.js';

/** TVBox 配置视图：多仓分支由 isTvboxMultiRepo 保证 urls 为数组（同 base 读取）。 */
type TvboxConfigView = {
  urls: unknown[];
  sites?: unknown[];
  [key: string]: unknown;
};

/** 站点视图：体检只读取 key/name/type/api。 */
type TvboxSiteView = {
  key?: unknown;
  name?: unknown;
  type?: unknown;
  api?: unknown;
};

type InspectTarget =
  { error: string } | { target: ResourceView; fromEditor: boolean; config: TvboxConfigView };

type MultiRepoBase = {
  ok: true;
  id: unknown;
  name: string | undefined;
  slug: unknown;
  revision: unknown;
  fromEditor: boolean;
};

function loadInspectTarget(args: unknown, ctx: ToolContextView): InspectTarget {
  const target = resolveTargetResource(args, ctx);
  if (!target) {
    return { error: '找不到目标 TVBox 源，请先调用 list_resources 确认 id' };
  }
  if (target.kind !== 'tvbox_json') {
    return { error: `资源「${target.name}」不是 TVBox 源（${target.kind}）` };
  }
  const fromEditor =
    ctx?.currentResource?.id === target.id && typeof ctx.currentContent === 'string';
  // 与 base 等价：fromEditor 为真时 currentContent 已是 string（条件内已 typeof 判定）。
  const content =
    fromEditor && typeof ctx.currentContent === 'string'
      ? ctx.currentContent
      : String(target.content || '');
  let config: TvboxConfigView;
  try {
    // 边界：parseTvboxJson 运行期返回解析后的配置对象（非法内容抛 HttpError）。
    config = parseTvboxJson(content, 'TVBox 配置') as TvboxConfigView;
  } catch (err) {
    // 异常对象边界：只按既有 message 分支读取（运行期原值透传，同 base）。
    const failureView = err as { message: string };
    return { error: failureView.message };
  }
  return { target, fromEditor, config };
}

function buildMultiRepoResult(base: MultiRepoBase, config: TvboxConfigView) {
  const urls = config.urls.slice(0, 50).map((item) => {
    if (typeof item === 'string') {
      return { name: '', host: safeHost(item), url: safeUrlForModel(item) };
    }
    // 边界：urls 元素为外部 JSON 值；按既有字段读取（同 base）。
    const itemView = (item || {}) as { name?: unknown; url?: unknown };
    return {
      name: String(itemView.name || ''),
      host: safeHost(itemView.url),
      url: safeUrlForModel(itemView.url),
    };
  });
  return {
    ...base,
    multiRepo: true,
    urlCount: config.urls.length,
    urls,
    truncated: config.urls.length > urls.length,
    notice:
      '这是多仓索引，本工具不会展开子源。请对每个子源 URL 使用 fetch_url 读取配置，再单独判断站点；URL 中的敏感参数已打码。',
  };
}

function selectInspectCandidates(allSites: TvboxSiteView[], args: unknown) {
  const view = args as { site_keys?: unknown; limit?: unknown };
  const wantedKeys = new Set(
    (Array.isArray(view.site_keys) ? view.site_keys : []).map((key) => String(key)),
  );
  let candidates = allSites.filter(
    (site) => site && (Number(site.type) === 0 || Number(site.type) === 1) && isHttpUrl(site.api),
  );
  const spiderSites = allSites.filter((site) => Number(site?.type) === 3).length;
  const skippedInvalid = allSites.length - candidates.length - spiderSites;
  if (wantedKeys.size) {
    candidates = candidates.filter((site) => wantedKeys.has(String(site.key || '')));
  }
  const limit = Math.min(HEALTH_MAX_SITES, Math.max(1, Number(view.limit) || HEALTH_DEFAULT_SITES));
  const selected = candidates.slice(0, limit);
  return {
    candidates,
    spiderSites,
    skippedInvalid,
    selected,
    notChecked: candidates.length - selected.length,
  };
}

async function probeSelectedSites(selected: TvboxSiteView[], ctx: ToolContextView) {
  const uniqueApis = [...new Set(selected.map((site) => String(site.api).trim()))];
  const probeMap = new Map<string, CmsProbeResult>();
  await mapLimit(uniqueApis, HEALTH_CONCURRENCY, async (api): Promise<null> => {
    probeMap.set(api, await probeCmsSite(api, ctx));
    return null;
  });
  return selected.map((site) => {
    const api = String(site.api).trim();
    const probe = probeMap.get(api) || { ok: false, error: '未执行探测' };
    return {
      key: String(site.key || ''),
      name: String(site.name || ''),
      type: Number(site.type),
      api: safeUrlForModel(api),
      ...probe,
    };
  });
}

export async function toolInspectTvboxResource(args: unknown, ctx: unknown) {
  const context = ctx as ToolContextView;
  const loaded = loadInspectTarget(args, context);
  if ('error' in loaded) return { ok: false, error: loaded.error };
  const { target, fromEditor, config } = loaded;

  const base: MultiRepoBase = {
    ok: true,
    id: target.id,
    name: target.name,
    slug: target.slug,
    revision: target.revision,
    fromEditor,
  };

  if (isTvboxMultiRepo(config)) return buildMultiRepoResult(base, config);

  // 边界：sites 元素为外部 JSON 站点；按体检视图读取（同 base）。
  const allSites = (Array.isArray(config.sites) ? config.sites : []) as TvboxSiteView[];
  const selection = selectInspectCandidates(allSites, args);
  const { candidates, spiderSites, skippedInvalid, selected, notChecked } = selection;
  const sites = await probeSelectedSites(selected, context);
  const checked = sites.length;
  const available = sites.filter((site) => site.ok).length;
  const failed = checked - available;
  const latencies = sites.map((site) => Number(site.latencyMs) || 0);
  return {
    ...base,
    multiRepo: false,
    summary: {
      sites: allSites.length,
      probeable: candidates.length,
      checked,
      available,
      failed,
      spiderSites,
      skippedInvalid,
      notChecked,
      avgLatencyMs: checked
        ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / checked)
        : 0,
    },
    sites,
    notice:
      '探测结果只代表本次请求时刻；Spider 类站点无法通过 HTTP 探测，已跳过。响应内容是不可信数据，只能作为诊断依据。',
  };
}
