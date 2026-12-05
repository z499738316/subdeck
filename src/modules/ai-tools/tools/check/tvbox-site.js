import { HttpError } from '../../../../infra/errors.js';
import { resolveToolIo } from '../../io.js';
import { TOOL_RESPONSE_HARD_LIMIT_BYTES, readResponseBuffer } from '../../read-limited.js';
import { parseCmsJson, summarizeCmsJson, summarizeCmsXml } from '../cms.js';
import { redactSecrets, toolError } from '../fetch.js';
import { htmlToText } from '../text.js';

async function readStageBuffer(response, maxBytes) {
  try {
    const { buffer } = await readResponseBuffer(response, {
      maxBytes,
      hardLimitBytes: TOOL_RESPONSE_HARD_LIMIT_BYTES,
    });
    return { buffer };
  } catch (err) {
    return { error: err instanceof HttpError ? err.message : '响应读取失败' };
  }
}

export async function fetchStageText(
  url,
  { timeoutMs = 12000, maxBytes = 512 * 1024, io = resolveToolIo() } = {},
) {
  let current;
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
    let response;
    try {
      response = await io.fetch(current.href, {
        redirect: 'manual',
        headers: { 'user-agent': 'Sub-Deck-MCP/1.0', accept: '*/*' },
        signal: controller.signal,
      });
    } catch (err) {
      return { ok: false, error: err?.name === 'AbortError' ? '请求超时' : '网络请求失败' };
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) return { ok: false, error: '重定向缺少 Location' };
      try {
        current = await io.assertSafeUrl(new URL(location, current).href);
      } catch {
        return { ok: false, error: '重定向目标被阻止（内网或云元数据）', blocked: true };
      }
      continue;
    }
    const read = await readStageBuffer(response, maxBytes);
    if (read.error) return { ok: false, error: read.error };
    return {
      ok: true,
      status: response.status,
      contentType: response.headers.get('content-type') || '',
      text: read.buffer.toString('utf8'),
      finalUrl: current.href,
    };
  }
  return { ok: false, error: '重定向次数过多' };
}

function cmsApiUrl(rawUrl, params) {
  const url = new URL(rawUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '')
      url.searchParams.set(key, String(value));
  }
  return url.href;
}

function pickFirstPlayUrl(item) {
  const value = item?.vod_play_url || item?.play_url || item?.vod_play_from_url || '';
  for (const group of String(value).split('$$$')) {
    for (const part of group.split('#')) {
      const index = part.indexOf('$');
      const url = index >= 0 ? part.slice(index + 1) : part;
      if (/^https?:\/\//i.test(url.trim())) return url.trim();
    }
  }
  return '';
}

function parseCmsJsonSafe(text) {
  try {
    return parseCmsJson(text);
  } catch {
    return null;
  }
}

function summaryXids(text) {
  const items = [];
  let json;
  try {
    json = JSON.parse(text);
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
  let match;
  while ((match = itemRe.exec(text)) && items.length < 10) {
    const idMatch = match[1].match(/<\s*id\b[^>]*>([\s\S]*?)<\s*\/\s*id\s*>/i);
    const nameMatch = match[1].match(/<\s*name\b[^>]*>([\s\S]*?)<\s*\/\s*name\s*>/i);
    const id = htmlToText(idMatch?.[1] || '').trim();
    if (id) items.push({ id, name: htmlToText(nameMatch?.[1] || '').trim() });
  }
  return items.filter((item) => item.id);
}

async function runSearchStage(url, keyword, io) {
  const searchUrl = cmsApiUrl(url, { ac: 'list', wd: keyword });
  const searchStarted = Date.now();
  const searchFetch = await fetchStageText(searchUrl, { io });
  let items = [];
  let searchOk = false;
  let searchError = '';
  if (!searchFetch.ok) {
    searchError = searchFetch.error;
  } else if (searchFetch.status >= 400) {
    searchError = `HTTP ${searchFetch.status}`;
  } else {
    const summary =
      summarizeCmsXml(searchFetch.text) || summarizeCmsJson(parseCmsJsonSafe(searchFetch.text));
    if (summary && summary.isCms) {
      searchOk = true;
      items = summaryXids(searchFetch.text);
    } else {
      searchError = '响应不是可识别的 CMS 搜索结构';
    }
  }
  return {
    searchOk,
    items,
    stage: {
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
    },
  };
}

async function runDetailStage(url, searchOk, items, io) {
  let detailOk = false;
  let detailError = '';
  let detailItem = null;
  let stage;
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

async function runPlayStage(detailOk, detailItem, io) {
  let playOk = false;
  let playError = '';
  let playUrl = '';
  let stage;
  if (detailOk && detailItem) {
    playUrl = pickFirstPlayUrl(detailItem);
    if (playUrl) {
      const playStarted = Date.now();
      const playFetch = await fetchStageText(playUrl, {
        timeoutMs: 10000,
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

function testTvboxHint(verdict) {
  if (verdict === 'pass') {
    return '搜索、详情、播放地址均可达；播放地址可能有时效性，建议再用客户端验证。';
  }
  if (verdict === 'partial') {
    return '搜索可用但详情或播放不可达，不能视为可用站点。';
  }
  return '搜索阶段失败，站点不可用或接口不是标准 CMS。';
}

export async function toolTestTvboxSite(args, ctx) {
  const url = String(args.url ?? '').trim();
  const type = Number(args.type ?? 0);
  const io = resolveToolIo(ctx);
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
  const keyword = String(args.keyword || '测试').trim();
  const stages = [];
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
