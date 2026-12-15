/* 书源/TVBox 挑战页特征识别（复制旧 analyze.js 纯函数）。 */

export interface BookSourceItemLike {
  header?: unknown;
  bookSourceUrl?: unknown;
  bookSourceName?: unknown;
  bookSourceGroup?: unknown;
  searchUrl?: unknown;
  enabled?: unknown;
}

export interface BookSourceL1Target {
  ok: boolean;
  reasonCode: string;
  url: string;
  host: string;
}

export interface BookSourceL2Target {
  applicable: boolean;
  unbuildable: boolean;
  url: string;
  host: string;
}

export interface BookSourceTarget {
  l1: BookSourceL1Target;
  l2: BookSourceL2Target;
  probeLevel: string;
  probeable: boolean;
  reasonCode: string;
}

function isHtmlType(value: unknown): boolean {
  const type = String(value || '').toLowerCase();
  return !type || type.startsWith('text/html') || type.startsWith('application/xhtml+xml');
}

export const DEFAULT_BOOK_SOURCE_UA = 'Sub-Deck-HealthCheck/1.0';
export const BOOK_SOURCE_KEY_PLACEHOLDER = '%E6%B5%8B%E8%AF%95';
export const MAX_URL_LENGTH = 2048;
export const MAX_UA_LENGTH = 512;

export function parseBookSourceUserAgent(item: BookSourceItemLike): string {
  let header = item?.header;
  if (typeof header === 'string') {
    const text = header.trim();
    if (!text || text.startsWith('@js') || text.startsWith('<js')) return DEFAULT_BOOK_SOURCE_UA;
    try {
      header = JSON.parse(text);
    } catch {
      return DEFAULT_BOOK_SOURCE_UA;
    }
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    return DEFAULT_BOOK_SOURCE_UA;
  }
  let ua = '';
  for (const [key, value] of Object.entries(header)) {
    if (key.toLowerCase() !== 'user-agent') continue;
    if (typeof value === 'string') ua = value;
    break;
  }
  ua = ua.replace(/[\r\n]/g, '').trim();
  return ua ? ua.slice(0, MAX_UA_LENGTH) : DEFAULT_BOOK_SOURCE_UA;
}

function analyzeL1(urlValue: unknown): BookSourceL1Target {
  const url = String(urlValue ?? '').trim();
  const base = { ok: false, reasonCode: 'no_probe_target', url: '', host: '' };
  if (!url) return base;
  if (url.length > MAX_URL_LENGTH) return base;
  if (/[\u0000-\u001f\u007f]/.test(url)) return base; // eslint-disable-line no-control-regex -- 拒绝控制字符
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ...base, reasonCode: 'invalid_url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return base;
  if (parsed.username || parsed.password) {
    return { ...base, reasonCode: 'invalid_url', host: parsed.hostname.toLowerCase() };
  }
  return { ok: true, reasonCode: '', url, host: parsed.hostname.toLowerCase() };
}

function analyzeL2(searchValue: unknown): BookSourceL2Target {
  const search = String(searchValue ?? '').trim();
  if (!search || /@js|<js/i.test(search)) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  const placeholders = [...search.matchAll(/\{\{([^{}]*)\}\}/g)];
  if (!placeholders.length) return { applicable: false, unbuildable: false, url: '', host: '' };
  if (placeholders.some((match) => match[1] !== 'key' && match[1] !== 'page')) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  if (!/^https?:\/\//i.test(search)) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  const built = search
    .replace(/\{\{key\}\}/g, BOOK_SOURCE_KEY_PLACEHOLDER)
    .replace(/\{\{page\}\}/g, '1');
  let parsed: URL;
  try {
    parsed = new URL(built);
  } catch {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  if (
    built.length > MAX_URL_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(built) || // eslint-disable-line no-control-regex -- 拒绝控制字符
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password
  ) {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  return { applicable: true, unbuildable: false, url: built, host: parsed.hostname.toLowerCase() };
}

export function analyzeBookSourceTarget(item: BookSourceItemLike): BookSourceTarget {
  const l1 = analyzeL1(item?.bookSourceUrl);
  const l2 = analyzeL2(item?.searchUrl);
  const probeLevel = l2.applicable || l2.unbuildable ? 'site_search' : 'site';
  return {
    l1,
    l2,
    probeLevel,
    probeable: l1.ok,
    reasonCode: l1.ok ? '' : l1.reasonCode,
  };
}

export function detectBookSourceChallenge(
  sample: string,
  finalUrl: string | null | undefined,
  contentType: string | null | undefined,
): string {
  if (!isHtmlType(contentType) || !sample) return '';
  const lower = sample.toLowerCase();
  const pathname = (() => {
    try {
      // new URL(null/undefined) 与 new URL('') 同样抛错，由 catch 归 ''。
      return new URL(finalUrl ?? '').pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const loginPath =
    /\/(login|signin|sign-in|passport|sso)(\/|$)/.test(pathname) ||
    /\/(auth|account)\/login/.test(pathname);
  const loginText = ['请先登录', '请登录后', '登录后查看', 'login required', 'please sign in'];
  const captcha = ['captcha', '验证码', '人机验证', '滑动验证', '安全验证'];
  const jsChallenge = [
    '__cf_chl',
    'cf-challenge',
    'cf_chl_opt',
    'challenge-platform',
    'just a moment...',
    'attention required! | cloudflare',
    'enable javascript',
    'javascript is required',
    '请开启 javascript',
    '请启用 javascript',
  ];
  if (
    loginPath ||
    loginText.some((item) => lower.includes(item)) ||
    captcha.some((item) => lower.includes(item))
  ) {
    return 'login_or_captcha';
  }
  // codeql[js/incomplete-multi-character-sanitization] 仅用于挑战页分类，不渲染/不输出
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(sample);
  const titleText = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, '').trim() : '';
  // codeql[js/bad-tag-filter] 仅用于挑战页分类，不渲染/不输出
  const visible = sample
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const shell = !titleText && visible.length < 50 && /<script/i.test(sample);
  if (jsChallenge.some((item) => lower.includes(item)) || shell) return 'js_challenge';
  return '';
}
