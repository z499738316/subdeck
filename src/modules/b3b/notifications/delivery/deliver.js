/*
 * 通知单次投递域（S4-15 自 src/notifications.js 原样移出）。
 * 最多 5 次重定向、逐跳 SSRF 校验、Webhook 跨源剥离鉴权/签名头、非 Webhook
 * 跨源直接失败、单次尝试共享 deadline、响应体两道 64KB 上限均逐字保持；
 * 为满足新函数 ≤60 行，把每跳 fetch 抽为 fetchHop、3xx 处理抽为 resolveRedirectHop、
 * 终态响应解释抽为 interpretFinalResponse，控制流与返回值顺序不变。
 * 301/302/303 仅对 Webhook 改为 GET 且丢弃 body（body 头与签名头同跳移除），
 * 307/308 保持当前跳的方法与 body；非 Webhook 保持原有 POST + 原 body 口径。
 */
import { assertSafeUrl } from '../../../tvbox/core/index.js';
import { timing } from './timing.js';
import { ERROR_MESSAGES, classifyFetchError, classifySafeUrlError, errorReason } from './errors.js';
import { buildChannelRequestWithDeps } from './request.js';
import { sendSmtpMail } from '../../../notifications/delivery/smtp.js';

const REDIRECT_LIMIT = 5;
const MAX_RESPONSE_BYTES = 64 * 1024;
const WEBHOOK_GET_STATUSES = Object.freeze([301, 302, 303]);
const REQUEST_BODY_HEADERS = Object.freeze([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
]);

/** 大小写不敏感地删除请求头，返回新对象；被剥离的头随跳传递，后续不恢复。 */
function withoutHeaders(headers, names) {
  const drop = new Set(names.map((name) => String(name).toLowerCase()));
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!drop.has(key.toLowerCase())) result[key] = value;
  }
  return result;
}

/** Webhook 下一跳：301/302/303 改 GET 并丢 body；307/308 保持当前方法与 body。 */
function nextWebhookHop(status, method, body) {
  if (WEBHOOK_GET_STATUSES.includes(Number(status))) {
    return { method: 'GET', body: undefined, dropBody: true };
  }
  return { method, body, dropBody: false };
}

async function readResponseLimited(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_RESPONSE_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    return { tooLarge: true, text: '' };
  }
  if (!response.body) return { tooLarge: false, text: '' };
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength || 0;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, text: '' };
      }
      if (value?.byteLength) chunks.push(Buffer.from(value));
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { tooLarge: false, text: Buffer.concat(chunks).toString('utf8') };
}

function parseJsonObject(text) {
  try {
    const parsed = JSON.parse(String(text || ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const FEISHU_ERROR_MESSAGES = {
  9499: '飞书请求体格式错误，请检查配置。',
  19021: '飞书签名校验失败：本版本暂不支持签名校验，请改用『自定义关键词』并填写 Sub-Deck。',
  19022: '飞书 IP 白名单拦截：请把服务器出口 IP 加入白名单或关闭 IP 白名单。',
  19024: '飞书关键词不匹配：请把机器人关键词设为 Sub-Deck。',
  11232: '飞书限流（100 次/分钟、5 次/秒），请稍后重试。',
};

const PUSHPLUS_ERROR_MESSAGES = {
  903: 'PushPlus token 无效，请重新复制；不要连续重试，以免 IP 被限制。',
  905: 'PushPlus 账号未实名认证，请完成实名后再试。',
  900: 'PushPlus 账号触发限额/限制，请稍后再试。',
  888: 'PushPlus 积分不足，请充值或稍后再试。',
  999: 'PushPlus 服务端校验失败，请稍后重试。',
  401: 'PushPlus 未授权：请检查 token 或 IP 白名单。',
  403: 'PushPlus 未授权：请检查 token 或 IP 白名单。',
  500: 'PushPlus 系统异常，请稍后重试。',
};

function invalidResponse(status) {
  return {
    ok: false,
    kind: 'invalid_response',
    status,
    retryable: false,
    message: ERROR_MESSAGES.invalid_response,
  };
}

/** 飞书：HTTP 2xx 且响应 JSON code === 0（兼容旧字段 StatusCode）。 */
function interpretFeishuResponse(status, text) {
  const parsed = parseJsonObject(text);
  if (!parsed) return invalidResponse(status);
  const hasCode = Object.prototype.hasOwnProperty.call(parsed, 'code');
  const raw = hasCode ? parsed.code : parsed.StatusCode;
  if (raw === undefined || raw === null || raw === '') return invalidResponse(status);
  const code = Number(raw);
  if (!Number.isFinite(code)) return invalidResponse(status);
  if (code === 0) return { ok: true, kind: '', status, message: '' };
  return {
    ok: false,
    kind: 'business',
    status,
    retryable: false,
    code,
    message: FEISHU_ERROR_MESSAGES[code] || `飞书返回错误 ${code}`,
  };
}

/** PushPlus：HTTP 2xx 且响应 JSON code === 200；500 按可重试处理。 */
function interpretPushplusResponse(status, text) {
  const parsed = parseJsonObject(text);
  if (!parsed) return invalidResponse(status);
  if (parsed.code === undefined || parsed.code === null || parsed.code === '') {
    return invalidResponse(status);
  }
  const code = Number(parsed.code);
  if (!Number.isFinite(code)) return invalidResponse(status);
  if (code === 200) return { ok: true, kind: '', status, message: '' };
  return {
    ok: false,
    kind: 'business',
    status,
    retryable: code === 500,
    code,
    message: PUSHPLUS_ERROR_MESSAGES[code] || `PushPlus 返回错误 ${code}`,
  };
}

function interpretFinalResponse(channel, status, text) {
  if (status >= 200 && status < 300) {
    if (channel.type === 'feishu') return interpretFeishuResponse(status, text);
    if (channel.type === 'pushplus') return interpretPushplusResponse(status, text);
    return { ok: true, kind: '', status, message: '' };
  }
  const kind = status >= 500 ? 'http_5xx' : 'http_4xx';
  return {
    ok: false,
    kind,
    status,
    message: errorReason(kind, { status }),
  };
}

/** 单跳 fetch：共享本次投递的剩余 deadline，超时/网络异常归类后原样返回。 */
async function fetchHop({ url, method, headers, body, deadline }) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    return { error: { ok: false, kind: 'timeout', status: 0, message: ERROR_MESSAGES.timeout } };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  let response;
  try {
    response = await fetch(url, {
      method,
      redirect: 'manual',
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const kind = classifyFetchError(err);
    return { error: { ok: false, kind, status: 0, message: errorReason(kind) } };
  } finally {
    clearTimeout(timer);
  }
  return { response };
}

/** 3xx 跳处理：取消响应体、复检 Location SSRF、跨源剥离/阻断；返回下一跳或错误。 */
async function resolveRedirectHop({ deps, channel, request, hop, current, response, attempt }) {
  if (response.body) await response.body.cancel().catch(() => {});
  const location = response.headers.get('location');
  if (!location || attempt >= REDIRECT_LIMIT) {
    return {
      error: {
        ok: false,
        kind: 'redirects',
        status: response.status,
        message: ERROR_MESSAGES.redirects,
      },
    };
  }
  const nextUrl = new URL(location, current).href;
  // 每一跳按实际目标 URL 重新计算，且权限只收不放：官方域名即使从自建地址跳转过来
  // 也强制禁止内网；官方地址出发的链路后续跳转同样不得放宽到内网（AC-19）。
  const nextAllowPrivate = hop.allowPrivate && resolveAllowPrivate(deps, channel, nextUrl);
  let next;
  try {
    next = await assertSafeUrl(nextUrl, { allowPrivate: nextAllowPrivate });
  } catch (err) {
    const kind = classifySafeUrlError(err);
    return { error: { ok: false, kind, status: 0, message: errorReason(kind) } };
  }
  let { headers, method, body } = hop;
  if (next.origin !== current.origin) {
    if (channel.type !== 'webhook') {
      return {
        error: {
          ok: false,
          kind: 'redirects',
          status: response.status,
          message: '跨源重定向已阻止',
        },
      };
    }
    // 鉴权头与签名头可能只对原站有效，跨源重定向一律丢弃（大小写不敏感），避免泄露。
    headers = withoutHeaders(headers, [...request.authHeaders, ...request.signatureHeaders]);
  }
  if (channel.type === 'webhook') {
    const rewrite = nextWebhookHop(response.status, method, body);
    ({ method, body } = rewrite);
    // 301/302/303 丢掉 body 时，body 相关头与签名头从这一跳起不再发送。
    if (rewrite.dropBody) {
      headers = withoutHeaders(headers, [...REQUEST_BODY_HEADERS, ...request.signatureHeaders]);
    }
  }
  return { next, hop: { headers, method, body, allowPrivate: nextAllowPrivate } };
}

/**
 * 默认放行内网/本机（2.6.6 功能批）：
 * - Webhook / ntfy / Bark / Gotify 默认 true；
 * - 飞书 / PushPlus 固定官方服务，保持 false；
 * - 官方 ntfy.sh / api.day.app 在任何渠道、任何一跳都强制 false（含解析到内网）。
 */
function resolveAllowPrivate(deps, channel, url) {
  const { NEW_CHANNEL_TYPES, isOfficialNotificationHost } = deps;
  if (isOfficialNotificationHost(url)) return false;
  return channel.type === 'webhook' || NEW_CHANNEL_TYPES.has(channel.type);
}

/**
 * 发送一次通知（S4-15 起实现移入本域）；公共入口由根门面保持。
 * 最多 5 次重定向，逐跳做 SSRF 校验；Webhook 跨源重定向丢弃自定义鉴权头；
 * 飞书/PushPlus/ntfy/Bark/Gotify 遇到跨源重定向直接失败，避免把 URL 或请求体
 * 中的 token 发到新 host；单次尝试 10s 超时；响应体最多读 64KB。
 */
export async function deliverOnceWithDeps(deps, { channel, payload }) {
  if (channel.type === 'email') {
    return sendSmtpMail({
      config: channel.config || {},
      title: payload.title,
      message: payload.message,
      deadline: Date.now() + timing.timeoutMs,
    });
  }
  const request = buildChannelRequestWithDeps(deps, channel, payload);
  if (!request.url) {
    return { ok: false, kind: 'invalid_url', status: 0, message: ERROR_MESSAGES.invalid_url };
  }
  const allowPrivate = resolveAllowPrivate(deps, channel, request.url);
  const deadline = Date.now() + timing.timeoutMs;
  let current;
  try {
    current = await assertSafeUrl(request.url, { allowPrivate });
  } catch (err) {
    const kind = classifySafeUrlError(err);
    return { ok: false, kind, status: 0, message: errorReason(kind) };
  }

  let hop = { headers: { ...request.headers }, method: 'POST', body: request.body, allowPrivate };
  for (let attempt = 0; attempt <= REDIRECT_LIMIT; attempt += 1) {
    const fetched = await fetchHop({ url: current.href, ...hop, deadline });
    if (fetched.error) return fetched.error;
    const response = fetched.response;

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const redirect = await resolveRedirectHop({
        deps,
        channel,
        request,
        hop,
        current,
        response,
        attempt,
      });
      if (redirect.error) return redirect.error;
      current = redirect.next;
      hop = redirect.hop;
      continue;
    }

    const limited = await readResponseLimited(response);
    if (limited.tooLarge) {
      return {
        ok: false,
        kind: 'too_large',
        status: response.status,
        message: ERROR_MESSAGES.too_large,
      };
    }
    return interpretFinalResponse(channel, response.status, limited.text);
  }
  return { ok: false, kind: 'redirects', status: 0, message: ERROR_MESSAGES.redirects };
}
