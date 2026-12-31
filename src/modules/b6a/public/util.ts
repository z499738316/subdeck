/*
 * B6a 公开订阅输出工具：ETag/304 由 @fastify/etag 处理，CORS 由 @fastify/cors 处理。
 * token 比较仍使用 node:crypto 常量时间比较。
 */
import crypto from 'node:crypto';

/** 公开请求的最小 seam：raw.url 保留原始 URL（旧后缀/路径匹配用），headers 为原始请求头。 */
export interface PublicRequest {
  raw: { url: string };
  headers: Record<string, unknown>;
}

/** 公开响应链式 seam；raw 供访问日志上下文挂载（access-log 在 finalize 时读取）。 */
export interface PublicReply {
  raw: { [key: symbol]: Record<string, unknown> | undefined };
  statusCode: number;
  code(status: number): PublicReply;
  type(value: string): PublicReply;
  header(name: string, value: string): PublicReply;
  headers(values: Record<string, string>): PublicReply;
  send(payload: string): unknown;
  removeHeader(name: string): void;
}

export function sha1(value: unknown) {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

export function sha256(value: unknown) {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(String(value), 'utf8'))
    .digest('hex');
}

export function safeEqual(left: unknown, right: unknown) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** token 顺序 query.token → x-access-token → x-token；不 trim、不做解码归一化。 */
export function publicToken(rawUrl: string, headers: Record<string, unknown> = {}) {
  const queryToken = (() => {
    try {
      return new URL(rawUrl, 'http://localhost').searchParams.get('token') || '';
    } catch {
      return '';
    }
  })();
  return queryToken || headers['x-access-token'] || headers['x-token'] || '';
}

/**
 * 公开内容响应：200/304 同头，HEAD 空 body；ETag/304 由 @fastify/etag 处理。
 */
export function sendPublicContent(
  request: PublicRequest,
  reply: PublicReply,
  body: unknown,
  contentType: string,
  extraHeaders: Record<string, string> = {},
) {
  const text = String(body ?? '');
  reply
    .code(200)
    .type(contentType)
    .header('Cache-Control', 'no-cache')
    .header('X-Content-Type-Options', 'nosniff')
    .headers(extraHeaders)
    .send(text);
}

/** 公开错误文本：text/plain + no-store + nosniff；CORS 由 @fastify/cors 统一追加。 */
export function sendPublicText(reply: PublicReply, status: number, text: unknown) {
  reply
    .code(status)
    .type('text/plain; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .send(String(text ?? ''));
}

export function rawPathname(rawUrl: string) {
  try {
    return new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return '';
  }
}

export function rawQuery(rawUrl: string) {
  try {
    return new URL(rawUrl, 'http://localhost').searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/** 已到期订阅聚合的占位订阅（按 target 格式返回只含提示节点的合法内容）。 */
export const EXPIRED_SUBSCRIPTION_NODE_NAME = '当前订阅已到期停止';

const EXPIRED_SS_USERINFO = Buffer.from('aes-128-gcm:expired', 'utf8').toString('base64url');
const EXPIRED_SS_URI = `ss://${EXPIRED_SS_USERINFO}@127.0.0.1:1#${encodeURIComponent(EXPIRED_SUBSCRIPTION_NODE_NAME)}`;
const EXPIRED_URI_LIST_BODY = `${EXPIRED_SS_URI}\n`;
const EXPIRED_BASE64_URI_LIST_BODY = Buffer.from(EXPIRED_URI_LIST_BODY, 'utf8').toString('base64');
const EXPIRED_CLASH_YAML_BODY = `proxies:
  - name: "${EXPIRED_SUBSCRIPTION_NODE_NAME}"
    type: socks5
    server: 127.0.0.1
    port: 1
`;
const EXPIRED_JSON_BODY = `${JSON.stringify([
  {
    name: EXPIRED_SUBSCRIPTION_NODE_NAME,
    type: 'socks5',
    server: '127.0.0.1',
    port: 1,
  },
])}\n`;
const EXPIRED_SINGBOX_BODY = `${JSON.stringify({
  outbounds: [
    {
      type: 'socks',
      tag: EXPIRED_SUBSCRIPTION_NODE_NAME,
      server: '127.0.0.1',
      server_port: 1,
    },
  ],
})}\n`;
const EXPIRED_SURGE_BODY = `${EXPIRED_SUBSCRIPTION_NODE_NAME} = socks5, 127.0.0.1, 1, username=expired, password=expired\n`;
const EXPIRED_LOON_BODY = `${EXPIRED_SUBSCRIPTION_NODE_NAME} = Socks5, 127.0.0.1, 1, expired, expired\n`;
const EXPIRED_QX_BODY = `shadowsocks=127.0.0.1:1, method=aes-128-gcm, password=expired, tag=${EXPIRED_SUBSCRIPTION_NODE_NAME}\n`;

const EXPIRED_BODIES: Readonly<Record<string, string>> = Object.freeze({
  mihomo: EXPIRED_CLASH_YAML_BODY,
  stash: EXPIRED_CLASH_YAML_BODY,
  egern: EXPIRED_CLASH_YAML_BODY,
  json: EXPIRED_JSON_BODY,
  singbox: EXPIRED_SINGBOX_BODY,
  surge: EXPIRED_SURGE_BODY,
  surgemac: EXPIRED_SURGE_BODY,
  surfboard: EXPIRED_SURGE_BODY,
  loon: EXPIRED_LOON_BODY,
  quantumultx: EXPIRED_QX_BODY,
  uri: EXPIRED_URI_LIST_BODY,
  v2ray: EXPIRED_BASE64_URI_LIST_BODY,
  shadowrocket: EXPIRED_BASE64_URI_LIST_BODY,
  default: EXPIRED_BASE64_URI_LIST_BODY,
});

export function buildExpiredSubscription(formatId: unknown): string {
  return EXPIRED_BODIES[String(formatId || '')] || EXPIRED_CLASH_YAML_BODY;
}

/** 布尔 query 开关（沿用既有口径：true/1/yes，大小写不敏感）。 */
export function truthyFlag(value: unknown) {
  return ['true', '1', 'yes'].includes(
    String(value ?? '')
      .trim()
      .toLowerCase(),
  );
}

/** 到期订阅聚合占位响应（纯节点与完整配置共用）。 */
export function sendExpiredSubscription(
  request: PublicRequest,
  reply: PublicReply,
  format: { id: string; contentType: string },
) {
  sendPublicContent(request, reply, buildExpiredSubscription(format.id), format.contentType, {
    'X-SubDeck-Format': String(format.id),
    'X-SubDeck-Mode': 'expired',
    'X-SubDeck-Expired': '1',
  });
}
