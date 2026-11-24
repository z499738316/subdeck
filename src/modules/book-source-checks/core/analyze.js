import {
  BOOK_SOURCE_KEY_PLACEHOLDER,
  DEFAULT_BOOK_SOURCE_UA,
  MAX_UA_LENGTH,
  MAX_URL_LENGTH,
} from './constants.js';

/*
 * 书源探测目标构造与挑战特征（S6-6b-2 自 src/book-source-checks.js 原样移出）。
 * 只构造 URL、不发请求；控制字符/模板/JS 规则一律判定不可探测，判定顺序与文案不变。
 */

function isHtmlType(value) {
  const type = String(value || '').toLowerCase();
  return !type || type.startsWith('text/html') || type.startsWith('application/xhtml+xml');
}

export function parseBookSourceUserAgent(item) {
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

function analyzeL1(urlValue) {
  const url = String(urlValue ?? '').trim();
  const base = {
    ok: false,
    reasonCode: 'no_probe_target',
    url: '',
    host: '',
  };
  if (!url) return base;
  if (url.length > MAX_URL_LENGTH) return base;
  if (/[\u0000-\u001f\u007f]/.test(url)) return base; // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，拒绝含控制字符的 URL
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;

  let parsed;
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

function analyzeL2(searchValue) {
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
    // 相对地址或非 http(s) 的 searchUrl 不做 base 拼接，按仅站点处理。
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }

  const built = search
    .replace(/\{\{key\}\}/g, BOOK_SOURCE_KEY_PLACEHOLDER)
    .replace(/\{\{page\}\}/g, '1');
  let parsed;
  try {
    parsed = new URL(built);
  } catch {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  if (
    built.length > MAX_URL_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(built) || // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，拒绝含控制字符的 URL
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password
  ) {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  return {
    applicable: true,
    unbuildable: false,
    url: built,
    host: parsed.hostname.toLowerCase(),
  };
}

/** 分析一条书源可探测的 L1/L2 地址；不发起请求。 */
export function analyzeBookSourceTarget(item) {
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

export function detectBookSourceChallenge(sample, finalUrl, contentType) {
  if (!isHtmlType(contentType) || !sample) return '';
  const lower = sample.toLowerCase();
  const pathname = (() => {
    try {
      return new URL(finalUrl).pathname.toLowerCase();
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
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(sample);
  const titleText = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, '').trim() : '';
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

export { analyzeL1, analyzeL2 };
