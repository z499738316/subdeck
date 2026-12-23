/*
 * 插件页 CSP 按请求构建（修复 WebKit 下 'self' 不匹配不透明 origin）。
 *
 * 修复前（4.25.0–4.31.0）插件页 CSP 是静态常量：sandbox 无 allow-same-origin，
 * 插件文档为不透明 origin；CSP 的 'self' 在 WebKit（Safari 全家）下按标准基于
 * origin 比较，不透明 origin 无 scheme/host/port，匹配不到任何绝对 URL，插件页
 * 对宿主的全部请求被 connect-src 拦截（「无法连接插件 API」）。Chromium 历史上
 * 按文档地址宽松匹配 'self'，不受影响。
 *
 * 修复口径（裁决 1）：URL 类七指令在既有来源之外追加本次请求解析出的对外 origin
 * （resolvePublicUrl 同一解析链：可信反代转发头 → 直连 Host/TLS；public_base_url
 * 配置不参与 CSP——插件页 fetch 目标恒为文档 origin）。单 scheme：解析出什么给
 * 什么；解析不出/非法时回退修复前常量。CSP 必须无条件写入（fail-closed）：缺
 * CSP 等于缺 sandbox 指令，插件文档会变成宿主真实 origin。
 */
import { resolvePublicUrl } from '../../infra/public-url.js';

/** sandbox 段逐字不变（INV-02）：顶层直开同样保持不透明 origin。 */
const SANDBOX_SEGMENT = 'sandbox allow-scripts allow-forms allow-modals allow-downloads';

interface CspSegment {
  readonly directive: string;
  readonly sources: readonly string[];
  /** URL 类七指令追加 origin；non-fetch 指令（frame-ancestors 等）不动。 */
  readonly appendOrigin: boolean;
}

/** 11 段顺序与修复前一致；追加只发生在末尾，不替换 'self'（INV-03）。 */
const CSP_SEGMENTS: readonly CspSegment[] = [
  {
    directive: 'default-src',
    sources: ["'self'", "'unsafe-inline'", 'data:', 'blob:'],
    appendOrigin: true,
  },
  {
    directive: 'script-src',
    sources: ["'self'", "'unsafe-inline'", 'data:', 'blob:'],
    appendOrigin: true,
  },
  { directive: 'style-src', sources: ["'self'", "'unsafe-inline'"], appendOrigin: true },
  { directive: 'img-src', sources: ["'self'", 'data:', 'blob:'], appendOrigin: true },
  { directive: 'font-src', sources: ["'self'", 'data:'], appendOrigin: true },
  { directive: 'connect-src', sources: ["'self'"], appendOrigin: true },
  { directive: 'frame-ancestors', sources: ["'self'"], appendOrigin: false },
  { directive: 'base-uri', sources: ["'none'"], appendOrigin: false },
  { directive: 'form-action', sources: ["'self'"], appendOrigin: true },
  { directive: 'object-src', sources: ["'none'"], appendOrigin: false },
];

/** origin 后置断言（裁决 2）：只允许 scheme://host[:port]（含方括号 IPv6）。 */
const ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.\-:[\]]+$/;
// URL 解析器会剥离 TAB/CR/LF 再解析（new URL('http://a.test\t:8787') 可解析成功），
// 控制字符必须在进入 URL 解析前按原文拒绝，不能依赖 origin 正则兜底。
const CONTROL_RE = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 有意拒绝 CSP 来源中的 C0 控制字符和 DEL

interface CspRawRequest {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { encrypted?: unknown; remoteAddress?: unknown };
  connection?: unknown;
  [key: string]: unknown;
}

/** 由公开地址 baseUrl 提取 origin；解析不出/非法返回 null（回退修复前常量）。 */
export function pluginUiCspOrigin(baseUrl: unknown): string | null {
  if (typeof baseUrl !== 'string' || !baseUrl || CONTROL_RE.test(baseUrl)) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  const origin = parsed.origin;
  if (!origin || origin === 'null' || !ORIGIN_RE.test(origin)) return null;
  return origin;
}

/** 结构化渲染：按段拼装，禁止整串字符串替换（IC-04）。 */
function renderCsp(origin: string | null): string {
  const segments: string[] = [SANDBOX_SEGMENT];
  for (const segment of CSP_SEGMENTS) {
    const sources = segment.sources.join(' ');
    segments.push(
      origin && segment.appendOrigin
        ? `${segment.directive} ${sources} ${origin}`
        : `${segment.directive} ${sources}`,
    );
  }
  return segments.join('; ');
}

/** 修复前常量（回退基线）：无 origin 渲染，与 4.25.0 起的静态串逐字一致。 */
export const PLUGIN_UI_CSP = renderCsp(null);

/**
 * 按公开地址构建插件页 CSP：七条 URL 类指令追加 origin，其余段不变。
 * baseUrl 为空串、非 URL、非 http(s)、非法 Host 形态时返回修复前常量。
 */
export function buildPluginUiCsp(baseUrl: unknown): string {
  return renderCsp(pluginUiCspOrigin(baseUrl));
}

/**
 * 请求级入口：origin 取 resolvePublicUrl（同一解析链，不传 configured——
 * public_base_url 不参与 CSP；不传 trustProxy/proxySecret，resolvePublicUrl →
 * isTrustedProxyRequest 的默认参数即读取 TRUST_PROXY/PROXY_SECRET 环境变量，与
 * security.ts/csrf.ts 同口径）。任何解析异常回退修复前常量，页面仍 200（IC-09）。
 */
export function pluginUiCspForRequest(raw: CspRawRequest | null | undefined): string {
  try {
    const resolved = resolvePublicUrl(raw as Parameters<typeof resolvePublicUrl>[0]);
    return buildPluginUiCsp(resolved.baseUrl);
  } catch {
    return PLUGIN_UI_CSP;
  }
}
