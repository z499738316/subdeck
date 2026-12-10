/*
 * 访问日志路径脱敏唯一实现（B1/B3a/B5a 共用）：
 * 先去原始 query，再解码一次，解码后再次剥离 query/fragment（覆盖 `%3F`/`%23`），
 * 最后剥控制字符、去尾斜杠、替换视频签名 ID 与裸 PAT 令牌。
 */
import { redactPatTokens } from './pat-redact.js';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL，防日志伪造
const SIGNED_VIDEO_PATTERN =
  /\/v1\/videos\/sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}(?=\/content(?:\/|$)|$)/g;
const SIGNED_VIDEO_ID_PATTERN = /sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}/g;

/**
 * 去掉 query/fragment。
 * @param {string} pathname
 * @returns {string}
 */
function stripQueryAndFragment(pathname) {
  return pathname.split('#')[0].split('?')[0];
}

/**
 * 解码一次，非法编码保留原样。
 * @param {string} text
 * @returns {string}
 */
function decodeOnce(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    // 非法编码保留原样；路由层会拒绝该请求。
    return text;
  }
}

/**
 * variant 专用：最多解码 3 层并每层剥离 query/fragment，覆盖 `%3F`/`%23`
 * 及其多重编码（如 `%253Ftoken=`）；非法编码/解码不再变化时停止。
 * @param {unknown} value
 * @returns {string}
 */
function decodeAndStripQuery(value) {
  let current = stripQueryAndFragment(String(value ?? ''));
  for (let round = 0; round < 3; round += 1) {
    if (!current.includes('%')) break;
    const decoded = stripQueryAndFragment(decodeOnce(current));
    if (decoded === current) break;
    current = decoded;
  }
  return current;
}

/**
 * 路径脱敏：去 query/fragment（含解码出的 `%3F`/`%23`）、解码一次、剥控制字符、
 * 去尾斜杠、视频签名替换 [signed]。
 *
 * `controlBeforeTrailingSlash` 保留两套既有顺序：B1/B5a 先剥控制字符再去尾斜杠；
 * B3a 公开内容日志先归一尾斜杠再剥控制字符（老 characterization 语义）。
 * @param {unknown} url
 * @param {{ maxLength?: number, controlBeforeTrailingSlash?: boolean }} [options]
 * @returns {string}
 */
export function sanitizeAccessPath(
  url,
  { maxLength = Infinity, controlBeforeTrailingSlash = true } = {},
) {
  let pathname = stripQueryAndFragment(String(url ?? '')) || '/';
  pathname = decodeOnce(pathname);
  pathname = stripQueryAndFragment(pathname);
  if (controlBeforeTrailingSlash) {
    pathname = pathname.replace(CONTROL_PATTERN, '');
    pathname = pathname.replace(/\/+$/, '') || '/';
  } else {
    pathname = pathname.replace(/\/+$/, '') || '/';
    pathname = pathname.replace(CONTROL_PATTERN, '');
  }
  pathname = pathname.replace(SIGNED_VIDEO_PATTERN, '/v1/videos/[signed]');
  pathname = /** @type {string} */ (redactPatTokens(pathname));
  return maxLength === Infinity ? pathname : pathname.slice(0, maxLength);
}

/**
 * 访问日志 variant 脱敏（旧 writer 的 80 字符口径）：
 * 最多解码 3 层并剥离 query/fragment（覆盖 `%3F`/`%23` 及多重编码形状）、
 * 剥控制字符、视频签名 ID 替换 `[signed]`，最后截断。variant 只作排障，
 * 不保留任何 token/签名/query 形状。
 * @param {unknown} value
 * @param {{ maxLength?: number }} [options]
 * @returns {string}
 */
export function sanitizeAccessVariant(value, { maxLength = 80 } = {}) {
  let text = decodeAndStripQuery(value);
  text = text.replace(CONTROL_PATTERN, '');
  text = text.replace(SIGNED_VIDEO_ID_PATTERN, '[signed]');
  text = /** @type {string} */ (redactPatTokens(text));
  return maxLength === Infinity ? text : text.slice(0, maxLength);
}
