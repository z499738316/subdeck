import { HttpError } from '../../../../infra/errors.js';
import { resolveToolIo } from '../../io.js';
import {
  TOOL_RESPONSE_HARD_LIMIT_BYTES,
  isToolTimeoutError,
  readResponseBuffer,
} from '../../read-limited.js';
import { parseCmsJson, summarizeCmsJson, summarizeCmsXml } from '../cms.js';
import { redactSecrets, toolError } from '../fetch.js';
import { htmlToText } from '../text.js';
import type { ToolContextView } from '../shared.js';

/** CMS JSON 列表项视图：只读取搜索/详情/播放需要的既有字段。 */
type CmsItemView = {
  id?: unknown;
  vod_id?: unknown;
  name?: unknown;
  vod_name?: unknown;
  play_url?: unknown;
  vod_play_url?: unknown;
  vod_play_from_url?: unknown;
};

type CmsJsonView = { list?: CmsItemView[]; data?: CmsItemView[] } | null;

/** 单阶段结果（三阶段共用同一键集）。 */
type TvboxStage = {
  stage: string;
  ok: boolean;
  url: string;
  status: number;
  elapsed_ms: number;
  item_count: number;
  sample: string[];
  error: string;
};

/** fetchStageText 成功/失败分支（实现内部使用）。 */
type StageTextOk = {
  ok: true;
  status: number;
  contentType: string;
  text: string;
  finalUrl: string;
};

type StageTextFail = { ok: false; error: string; blocked?: boolean };

/**
 * 调用方可见的读取视图：字段由各分支按需提供；读取方只在对应分支读取
 * （与 base 的直接字段读取一致，缺失字段运行期仍为 undefined，不新增默认值）。
 */
type StageTextView = {
  ok: boolean;
  error: string;
  status: number;
  contentType: string;
  text: string;
  finalUrl: string;
  blocked?: boolean;
};

type ToolIo = ReturnType<typeof resolveToolIo>;

type StageOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  io?: ToolIo;
};

/** 单跳响应视图（注入 fetch/生产 outboundFetch 运行期均返回该形状）。 */
type StageBody = {
  getReader: () => {
    read: () => Promise<{ done: boolean; value: Uint8Array }>;
    cancel: () => Promise<unknown>;
    releaseLock?: () => void;
  };
  cancel: () => Promise<unknown>;
};

type StageWireResponse = {
  status: number;
  headers: { get: (name: string) => string | null };
  body: StageBody | null;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

/** 搜索项：summaryXids 产出的 id/name 恒为字符串，其余字段按 CMS 形状透传。 */
type SearchItem = CmsItemView & { id: string; name: string };

async function readStageBuffer(
  response: StageWireResponse,
  maxBytes: number,
  deadlineAt: number,
): Promise<{ buffer: Buffer } | { error: string }> {
  try {
    const { buffer } = await readResponseBuffer(response, {
      maxBytes,
      hardLimitBytes: TOOL_RESPONSE_HARD_LIMIT_BYTES,
      deadlineAt,
    });
    return { buffer };
  } catch (err) {
    if (isToolTimeoutError(err)) return { error: '请求超时' };
    const view = err as { name?: unknown } | null | undefined;
    if (view?.name === 'AbortError' || view?.name === 'TimeoutError') {
      return { error: '请求超时' };
    }
    return { error: err instanceof HttpError ? err.message : '响应读取失败' };
  }
}

function isStageAbort(err: unknown) {
  const view = err as { name?: unknown } | null | undefined;
  return view?.name === 'AbortError' || view?.name === 'TimeoutError';
}

async function readStageHop(
  current: URL,
  response: StageWireResponse,
  maxBytes: number,
  deadlineAt: number,
): Promise<StageTextView | StageTextOk | StageTextFail | { next: URL }> {
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    if (response.body) await response.body.cancel().catch(() => {});
    const location = response.headers.get('location');
    if (!location) return { ok: false, error: '重定向缺少 Location' };
    try {
      return { next: new URL(location, current) };
    } catch {
      return { ok: false, error: '重定向目标无效' };
    }
  }
  const read = await readStageBuffer(response, maxBytes, deadlineAt);
  if ('error' in read) return { ok: false, error: read.error };
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get('content-type') || '',
    text: read.buffer.toString('utf8'),
    finalUrl: current.href,
  };
}

function resolveStageTimeout(options: StageOptions, io: ToolIo): number {
  const configured = Number(options.timeoutMs);
  if (Number.isFinite(configured) && configured > 0) return Math.round(configured);
  const injected = Number(io.timeoutMs);
  if (Number.isFinite(injected) && injected > 0) return Math.round(injected);
  return 12000;
}

export function fetchStageText(url: string, options?: StageOptions): Promise<StageTextView>;
export async function fetchStageText(
  url: string,
  options: StageOptions = {},
): Promise<StageTextView | StageTextOk | StageTextFail> {
  const io = options.io ?? resolveToolIo(undefined);
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const timeoutMs = resolveStageTimeout(options, io);
  let current: URL;
  try {
    current = await io.assertSafeUrl(url);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof HttpError ? err.message : 'URL 被阻止',
      blocked: true,
    };
  }
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; attempt <= 3; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { ok: false, error: '请求超时' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    timer.unref?.();
    try {
      let response: StageWireResponse;
      try {
        // 边界：注入 fetch / outboundFetch 的返回形态由传输实现决定（base 同样直接读取）。
        response = (await io.fetch(current, {
          redirect: 'manual',
          headers: { 'user-agent': 'Sub-Deck-MCP/1.0', accept: '*/*' },
          signal: controller.signal,
        })) as StageWireResponse;
      } catch (err) {
        return { ok: false, error: isStageAbort(err) ? '请求超时' : '网络请求失败' };
      }
      const hop = await readStageHop(current, response, maxBytes, deadline);
      if ('next' in hop) {
        try {
          current = await io.assertSafeUrl(hop.next.href);
        } catch {
          controller.abort();
          return { ok: false, error: '重定向目标被阻止（内网或云元数据）', blocked: true };
        }
        continue;
      }
      if (hop.ok === false) controller.abort();
      return hop;
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: '重定向次数过多' };
}

function cmsApiUrl(rawUrl: string, params: Record<string, unknown>): string {
  const url = new URL(rawUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '')
      url.searchParams.set(key, String(value));
  }
  return url.href;
}

function pickFirstPlayUrl(item: unknown): string {
  // 边界：详情项来自外部 JSON；按既有动态字段读取（同 base）。
  const view = (item || {}) as CmsItemView;
  const value = view.vod_play_url || view.play_url || view.vod_play_from_url || '';
  for (const group of String(value).split('$$$')) {
    for (const part of group.split('#')) {
      const index = part.indexOf('$');
      const url = index >= 0 ? part.slice(index + 1) : part;
      if (/^https?:\/\//i.test(url.trim())) return url.trim();
    }
  }
  return '';
}

function parseCmsJsonSafe(text: string): CmsJsonView {
  try {
    // 边界：JSON.parse 结果在 cms.parseCmsJson 内已判定为对象；按既有动态字段读取（同 base）。
    return parseCmsJson(text) as CmsJsonView;
  } catch {
    return null;
  }
}

function summaryXids(text: string): SearchItem[] {
  const items: SearchItem[] = [];
  let json: CmsJsonView;
  try {
    json = parseCmsJson(text) as CmsJsonView;
  } catch {
    json = null;
  }
  if (json) {
    const list = Array.isArray(json.list) ? json.list : Array.isArray(json.data) ? json.data : [];
    for (const item of list.slice(0, 10)) {
      items.push({
        id: String(item.vod_id ?? item.id ?? ''),
        name: String(item.vod_name ?? item.name ?? ''),
      });
    }
    return items.filter((item) => item.id);
  }
  const itemRe = /<\s*video\b[^>]*>([\s\S]*?)<\s*\/\s*video\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(text)) && items.length < 10) {
    const idMatch = match[1].match(/<\s*id\b[^>]*>([\s\S]*?)<\s*\/\s*id\s*>/i);
    const nameMatch = match[1].match(/<\s*name\b[^>]*>([\s\S]*?)<\s*\/\s*name\s*>/i);
    const id = htmlToText(idMatch?.[1] || '').trim();
    if (id) items.push({ id, name: htmlToText(nameMatch?.[1] || '').trim() });
  }
  return items.filter((item) => item.id);
}

async function runSearchStage(url: string, keyword: string, io: ReturnType<typeof resolveToolIo>) {
  const searchUrl = cmsApiUrl(url, { ac: 'list', wd: keyword });
  const searchStarted = Date.now();
  const searchFetch = await fetchStageText(searchUrl, { io });
  let items: SearchItem[] = [];
  let searchOk = false;
  let searchError = '';
  if (!searchFetch.ok) {
    searchError = searchFetch.error;
  } else if (searchFetch.status >= 400) {
    searchError = `HTTP ${searchFetch.status}`;
  } else {
    const summary =
      summarizeCmsXml(searchFetch.text) ||
      summarizeCmsJson(parseCmsJsonSafe(searchFetch.text) as Record<string, unknown>);
    if (summary && summary.isCms) {
      searchOk = true;
      items = summaryXids(searchFetch.text);
    } else {
      searchError = '响应不是可识别的 CMS 搜索结构';
    }
  }
  const stage: TvboxStage = {
    stage: 'search',
    ok: searchOk,
    url: redactSecrets(searchUrl),
    status: searchFetch.status || 0,
    elapsed_ms: Date.now() - searchStarted,
    item_count: items.length,
    sample: items
      .slice(0, 3)
      .map((item) => item.name)
      .filter(Boolean),
    error: searchError,
  };
  return {
    searchOk,
    items,
    stage,
  };
}

async function runDetailStage(
  url: string,
  searchOk: boolean,
  items: SearchItem[],
  io: ReturnType<typeof resolveToolIo>,
) {
  let detailOk = false;
  let detailError = '';
  let detailItem: CmsItemView | null = null;
  let stage: TvboxStage;
  if (searchOk && items.length) {
    const detailUrl = cmsApiUrl(url, { ac: 'detail', ids: items[0].id });
    const detailStarted = Date.now();
    const detailFetch = await fetchStageText(detailUrl, { io });
    if (!detailFetch.ok) {
      detailError = detailFetch.error;
    } else if (detailFetch.status >= 400) {
      detailError = `HTTP ${detailFetch.status}`;
    } else {
      const data = parseCmsJsonSafe(detailFetch.text);
      detailItem = data?.list?.[0] || data?.data?.[0] || items[0];
      detailOk = Boolean(detailItem && (detailItem.vod_name || detailItem.name));
      if (!detailOk) detailError = '详情响应没有条目';
    }
    stage = {
      stage: 'detail',
      ok: detailOk,
      url: redactSecrets(detailUrl),
      status: detailFetch.status || 0,
      elapsed_ms: Date.now() - detailStarted,
      item_count: detailOk ? 1 : 0,
      sample: detailItem ? [String(detailItem.vod_name || detailItem.name || '')] : [],
      error: detailError,
    };
  } else {
    stage = {
      stage: 'detail',
      ok: false,
      url: '',
      status: 0,
      elapsed_ms: 0,
      item_count: 0,
      sample: [],
      error: '搜索未返回条目，跳过详情',
    };
  }
  return { detailOk, detailItem, stage };
}

async function runPlayStage(detailOk: boolean, detailItem: unknown, io: ToolIo) {
  let playOk = false;
  let playError = '';
  let playUrl = '';
  let stage: TvboxStage;
  if (detailOk && detailItem) {
    playUrl = pickFirstPlayUrl(detailItem);
    if (playUrl) {
      const playStarted = Date.now();
      const playFetch = await fetchStageText(playUrl, {
        timeoutMs: io.timeoutMs ?? 10000,
        maxBytes: 64 * 1024,
        io,
      });
      if (!playFetch.ok) {
        playError = playFetch.error;
      } else if (playFetch.status >= 400) {
        playError = `HTTP ${playFetch.status}`;
      } else {
        playOk = true;
      }
      stage = {
        stage: 'play',
        ok: playOk,
        url: redactSecrets(playUrl),
        status: playFetch.status || 0,
        elapsed_ms: Date.now() - playStarted,
        item_count: playOk ? 1 : 0,
        sample: playOk ? [playUrl.split('?')[0]] : [],
        error: playError,
      };
    } else {
      stage = {
        stage: 'play',
        ok: false,
        url: '',
        status: 0,
        elapsed_ms: 0,
        item_count: 0,
        sample: [],
        error: '详情里没有可用的播放地址',
      };
    }
  } else {
    stage = {
      stage: 'play',
      ok: false,
      url: '',
      status: 0,
      elapsed_ms: 0,
      item_count: 0,
      sample: [],
      error: '详情未通过，跳过播放检测',
    };
  }
  return { playOk, playUrl, stage };
}

function testTvboxHint(verdict: string): string {
  if (verdict === 'pass') {
    return '搜索、详情、播放地址均可达；播放地址可能有时效性，建议再用客户端验证。';
  }
  if (verdict === 'partial') {
    return '搜索可用但详情或播放不可达，不能视为可用站点。';
  }
  return '搜索阶段失败，站点不可用或接口不是标准 CMS。';
}

export async function toolTestTvboxSite(args: unknown, ctx: unknown) {
  // 边界：模型参数与执行器 ctx 由工具契约提供；按既有字段读取（同 base）。
  const view = args as { url?: unknown; type?: unknown; keyword?: unknown };
  const url = String(view.url ?? '').trim();
  const type = Number(view.type ?? 0);
  const io = resolveToolIo(ctx as ToolContextView);
  if (!url) return toolError('invalid_arguments', '缺少 url');
  if (type === 1) {
    return toolError('unsupported_type', 'type=1 的 JSON 爬虫站点需要专用 Spider，P0 不支持实测');
  }
  if (type === 3) {
    return toolError('unsupported_spider', 'Spider 类站点依赖 csp 脚本，P0 不支持实测');
  }
  if (type !== 0) return toolError('unsupported_type', `不支持的站点类型：${type}`);
  try {
    await io.assertSafeUrl(url);
  } catch (err) {
    return toolError('target_blocked', err instanceof HttpError ? err.message : '目标地址被阻止');
  }
  const keyword = String(view.keyword || '测试').trim();
  const stages: TvboxStage[] = [];
  const started = Date.now();

  const search = await runSearchStage(url, keyword, io);
  stages.push(search.stage);

  const detail = await runDetailStage(url, search.searchOk, search.items, io);
  stages.push(detail.stage);

  const play = await runPlayStage(detail.detailOk, detail.detailItem, io);
  stages.push(play.stage);

  const verdict = stages.every((stage) => stage.ok) ? 'pass' : search.searchOk ? 'partial' : 'fail';
  return {
    ok: true,
    type: 0,
    url: redactSecrets(url),
    verdict,
    elapsed_ms: Date.now() - started,
    stages,
    summary: {
      search: search.searchOk,
      detail: detail.detailOk,
      play: play.playOk,
    },
    hint: testTvboxHint(verdict),
  };
}
