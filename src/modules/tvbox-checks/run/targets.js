/* S4-22 C2：目标提取与地址分析（自 src/tvbox-checks.js 随迁，语义零改动）。 */
import { sha1 } from '../../../infra/crypto.js';
import { isTvboxMultiRepo, normalizeTvboxMultiRepoUrls, parseTvboxJson } from '../../../tvbox.js';

const MAX_URL_LENGTH = 2048;

function hashOf(value) {
  return sha1(String(value ?? '').trim());
}

export function analyzeTvboxTargetUrl(value) {
  const url = String(value ?? '').trim();
  const base = { ok: false, reasonCode: 'invalid_url', url: '', host: '' };
  if (!url || url.length > MAX_URL_LENGTH) return base;
  // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
  if (/[\u0000-\u001f\u007f]/.test(url)) return base;
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return base;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return base;
  if (parsed.username || parsed.password) return base;
  return { ok: true, reasonCode: '', url, host: parsed.hostname.toLowerCase() };
}

function resolveTargetUrl(value, baseUrl) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (!baseUrl) return raw;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return raw;
  }
}

/**
 * 提取一个 TVBox 资源中的可探测目标：
 * - 单仓：sites[].api、lives[].url
 * - 多仓：索引 urls[].url（只探测子项 URL，不递归展开子仓内容）
 * 跳过 @js / 非 http(s) / 相对地址无法解析的条目。
 */
export function extractTvboxTargets(resource, deps) {
  const content = resource?.content || '';
  const baseUrl = /^https?:\/\//i.test(resource?.sourceUrl || '') ? resource.sourceUrl : '';
  let config;
  try {
    config = parseTvboxJson(content, 'TVBox 配置');
  } catch {
    return { targets: [], multiRepo: false, parseError: 'resource_parse_error' };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { targets: [], multiRepo: false, parseError: 'resource_parse_error' };
  }
  const targets = [];
  const seen = new Set();
  const push = (type, name, rawUrl) => {
    const url = resolveTargetUrl(rawUrl, baseUrl);
    const analysis = analyzeTvboxTargetUrl(url);
    if (!analysis.ok) return;
    const hash = hashOf(`${type}\n${analysis.url}`);
    if (seen.has(hash)) return;
    seen.add(hash);
    targets.push({
      type,
      name: deps.clampText(name, 120),
      targetName: deps.clampText(name || analysis.host, 120),
      hash,
      url: analysis.url,
      host: analysis.host,
    });
  };

  if (isTvboxMultiRepo(config)) {
    let children;
    try {
      children = normalizeTvboxMultiRepoUrls(config.urls, {
        baseUrl,
        label: `TVBox 资源「${resource.name || ''}」`,
      });
    } catch {
      children = [];
    }
    for (const child of children) push('multirepo', child.name, child.url);
    return { targets, multiRepo: true, parseError: '' };
  }

  for (const site of Array.isArray(config.sites) ? config.sites : []) {
    if (!site || typeof site !== 'object') continue;
    push('site', site.name || site.key || '', site.api);
  }
  for (const live of Array.isArray(config.lives) ? config.lives : []) {
    if (!live || typeof live !== 'object') continue;
    push('live', live.name || live.group || '', live.url);
  }
  return { targets, multiRepo: false, parseError: '' };
}
