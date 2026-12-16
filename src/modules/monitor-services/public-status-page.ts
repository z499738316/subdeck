/*
 * 公开服务状态页 /status/<slug>（R-09…R-13）。
 *
 * 默认关闭；关闭/slug 不存在/token 缺失或错误/轮换或重置后统一 404（同 body/headers）。
 * 4.1 起只接受 /status/ 前缀；旧 /status-page/ 已 404（不进入同一渲染器）。
 * 先校验 slug 再校验 token，二者都常量时间比较（空值 fail-closed）；校验通过前不查询
 * 监控数据。专用响应：no-store、固定 CSP、no-referrer、noindex，无 ETag/CORS。
 * 授权通过后渲染结果缓存 30 秒（STATUS_PAGE_CACHE_TTL_MS），吸收公开链接高频访问；
 * 客户端响应仍始终 no-store，设置变化（重置/轮换/开关）使缓存键失效。
 * 页面只渲染名称/分组/状态/可用率/心跳条/最近检查时间，不读取也不输出目标。
 *
 * B4 起本模块为纯渲染/授权规则：store 与 token 解密由调用方注入（旧 HTTP 门面注入
 * 旧 store/crypto，3.0-B4 注入 3.0 连接与平台 crypto），本文件不 import 旧
 * db/crypto/store，避免 B4 递归 import 图命中旧单例。
 */
import crypto from 'node:crypto';
import { resolveClientIp } from '../../infra/client-ip.js';
import { createFixedWindowLimiter } from '../monitor-hosts/rate-limiter.js';
import { maintenanceCoverage, windowCoversMonitor, windowStatusOf } from './maintenance.js';
import { eventScopeLabel, eventStatusLabel, selectPublicEvents } from './status-events.js';
import type { PublicEventLike } from './status-events.js';

const SLUG_PREFIXES = ['/status/'];
// 公开页聚合查询（每项 24h/30d COUNT + 50 条心跳）代价高；授权通过后缓存渲染结果
// 30 秒，吸收分享链接的高频访问；客户端仍始终 no-store。
export const STATUS_PAGE_CACHE_TTL_MS = 30_000;
// M17：按客户端 IP 固定窗口限流（120 次/60 秒）与 404 负缓存（最长 30 秒、有界）。
export const STATUS_PAGE_RATE_LIMIT = 120;
export const STATUS_PAGE_RATE_WINDOW_MS = 60_000;
export const STATUS_PAGE_404_CACHE_MAX = 512;
const PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};
const NOT_FOUND_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
  '<meta name="robots" content="noindex, nofollow"><title>页面不存在</title></head>' +
  '<body><p>页面不存在</p></body></html>';
/** 3.0 外部框架错误出口复用同一 404 体/头，保证与正常 404 逐字节一致。 */
export const STATUS_PAGE_NOT_FOUND_HTML = NOT_FOUND_HTML;
export const STATUS_PAGE_404_HEADERS: Record<string, string> = PAGE_HEADERS;
const STYLE = `
:root{color-scheme:light dark;--bg:#f8fafc;--fg:#0f172a;--muted:#64748b;--card:#fff;--line:#e2e8f0;--up:#16a34a;--down:#dc2626;--pending:#d97706}
@media (prefers-color-scheme: dark){:root{--bg:#0b1220;--fg:#e2e8f0;--muted:#94a3b8;--card:#111a2b;--line:#1f2b3d}}
*{box-sizing:border-box}body{margin:0;padding:24px;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:720px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}.overall{color:var(--muted);margin:0 0 24px}
h2{font-size:16px;margin:24px 0 12px}.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 10px}
.row{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}.name{font-weight:600}.status{font-size:13px;font-weight:600}
.status.up{color:var(--up)}.status.down{color:var(--down)}.status.pending{color:var(--pending)}
.meta{color:var(--muted);font-size:13px}.bars{display:flex;gap:2px;margin-top:10px;min-height:12px}
.hb{width:4px;height:12px;border-radius:1px;background:var(--line)}.hb.up{background:var(--up)}.hb.down{background:var(--down)}.hb.empty{background:var(--line)}
.empty-state{color:var(--muted)}
.banner{border-left:3px solid var(--pending);background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:0 0 10px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline}
.banner .meta{margin-left:auto}
.event .note{margin:8px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.status.maint{color:var(--fg);font-weight:600;display:inline-flex;align-items:center;gap:5px}
.status.maint::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--pending)}
.status.investigating::before,.status.identified::before,.status.monitoring::before{content:"";width:6px;height:6px;border-radius:50%;display:inline-block;margin-right:5px;background:var(--pending)}
.status.investigating::before{background:var(--down)}
.status.resolved::before{content:"";width:6px;height:6px;border-radius:50%;display:inline-block;margin-right:5px;background:var(--up)}
.event .row .status{color:var(--fg)}
`;
export const RATE_LIMIT_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<meta name="robots" content="noindex, nofollow"><title>请求过于频繁</title><style>' +
  ':root{color-scheme:light dark;--bg:#f8fafc;--fg:#0f172a;--muted:#64748b;--card:#fff;--line:#e2e8f0}' +
  '@media (prefers-color-scheme: dark){:root{--bg:#0b1220;--fg:#e2e8f0;--muted:#94a3b8;--card:#111a2b;--line:#1f2b3d}}' +
  '*{box-sizing:border-box}' +
  'body{margin:0;padding:24px;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}' +
  'main{max-width:720px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}' +
  'p{font-size:15px;line-height:1.6;color:var(--fg);margin:0}' +
  '</style></head><body><main><h1>请求过于频繁</h1>' +
  '<p>请求过于频繁，请稍后重试</p></main></body></html>';

export interface StatusPageRowLike {
  id?: unknown;
  name?: unknown;
  group_name?: unknown;
  status?: unknown;
  last_checked_at?: unknown;
}

interface HeartbeatLike {
  status?: unknown;
}

export type StatusPageWindowLike = {
  startsAtMs?: unknown;
  endsAtMs?: unknown;
  starts_at_ms?: unknown;
  ends_at_ms?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  scopeType?: unknown;
  scopeMonitorIds?: unknown;
  scopeGroup?: unknown;
  title?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
};

export interface StatusPageSettingsLike {
  enabled?: unknown;
  tokenRequired?: unknown;
  slug?: string;
  tokenCipher?: string;
}

/** 注入 store 的最小形状（3.0 publicStore 结构兼容，零 diff）。 */
export interface StatusPageStorePort {
  readStatusPageSettings(): StatusPageSettingsLike;
  listStatusPageRows(): StatusPageRowLike[];
  listRecentHeartbeats(id: unknown, limit?: number): unknown[];
  availability(id: unknown, sinceIso: string): number | null;
  listMaintenanceWindows?(nowMs: unknown): StatusPageWindowLike[];
  listPublicEvents?(nowMs: unknown): PublicEventLike[];
}

export interface MonitorStatusPageDeps {
  store?: StatusPageStorePort;
  decryptToken?: (cipher: string) => string | null;
  now?: () => unknown;
  cacheTtlMs?: unknown;
  limiter?: ReturnType<typeof createFixedWindowLimiter>;
}

export interface StatusPageRequest {
  method?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; [key: symbol]: unknown } | null;
  connection?: { remoteAddress?: string };
}

interface StatusPageResponse {
  writeHead(status: number, headers: Record<string, unknown>): unknown;
  end(payload?: unknown): unknown;
}

interface CachedPage {
  key: string;
  expiresAt: number;
  html: string;
}
interface NotFoundEntry {
  expiresAt: number;
  html: string;
}

interface CacheState {
  cache: CachedPage | null;
  notFound: Map<string, NotFoundEntry>;
  settingsFp: string;
}

interface StatusPageContext {
  dataStore: StatusPageStorePort;
  decryptToken: (cipher: string) => string | null;
  now: () => number;
  cacheTtlMs: number;
  cacheState: CacheState;
  limiter: ReturnType<typeof createFixedWindowLimiter>;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 常量时间比较；长度不同直接 false。 */
export function safeEqualText(left: unknown, right: unknown): boolean {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function formatLocalTime(value: unknown): string {
  const time = Date.parse(String(value || ''));
  if (!Number.isFinite(time)) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(time));
  } catch {
    return new Date(time).toISOString();
  }
}

function availabilityText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)}%` : '—';
}

const ITEM_STATUS_TEXT: Record<string, string> = { up: '正常', down: '离线', pending: '检测中' };

function renderHeartbeatBars(heartbeats: readonly HeartbeatLike[]): string {
  const bars: string[] = [];
  for (let index = 0; index < 50 - heartbeats.length; index += 1) {
    bars.push('<span class="hb empty"></span>');
  }
  for (const beat of heartbeats) {
    bars.push(`<span class="hb ${beat.status === 'up' ? 'up' : 'down'}"></span>`);
  }
  return bars.join('');
}

function renderItem(
  row: StatusPageRowLike,
  nowMs: number,
  dataStore: StatusPageStorePort,
  maintenance: StatusPageWindowLike | null,
): string {
  const day = new Date(nowMs - 86400_000).toISOString();
  const month = new Date(nowMs - 30 * 86400_000).toISOString();
  const status = row.status === 'up' ? 'up' : row.status === 'down' ? 'down' : 'pending';
  // 边界：store 契约返回心跳行对象；与 base 一样按 status 读取。
  const heartbeats = dataStore.listRecentHeartbeats(row.id, 50) as HeartbeatLike[];
  const mantenanceTag = maintenance ? '<span class="status maint">维护中</span>' : '';
  return (
    '<article class="card"><div class="row">' +
    `<span class="name">${escapeHtml(row.name)}</span>` +
    `<span class="status ${status}">${ITEM_STATUS_TEXT[status]}</span>` +
    mantenanceTag +
    `<span class="meta">24h ${availabilityText(dataStore.availability(row.id, day))}</span>` +
    `<span class="meta">30d ${availabilityText(dataStore.availability(row.id, month))}</span>` +
    `<span class="meta">最近检查 ${escapeHtml(formatLocalTime(row.last_checked_at))}</span>` +
    '</div>' +
    `<div class="bars" aria-hidden="true">${renderHeartbeatBars(heartbeats)}</div></article>`
  );
}

function groupRows(rows: readonly StatusPageRowLike[]): Array<[string, StatusPageRowLike[]]> {
  const groups = new Map<string, StatusPageRowLike[]>();
  for (const row of rows) {
    // 等价：分组为空时使用固定「未分组」文案；非字符串真值在 base 同样直接作为键。
    const name = (row.group_name || '未分组') as string;
    const items = groups.get(name);
    if (items) items.push(row);
    else groups.set(name, [row]);
  }
  return [...groups.entries()].sort(([a], [b]) => {
    if (a === '未分组' && b !== '未分组') return 1;
    if (b === '未分组' && a !== '未分组') return -1;
    return a.localeCompare(b, 'zh-CN');
  });
}

function sortItems(rows: readonly StatusPageRowLike[]): StatusPageRowLike[] {
  return [...rows].sort((a, b) => {
    const rank = (row: StatusPageRowLike): number => (row.status === 'down' ? 0 : 1);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    // 边界：store 行 name 为文本列；与 base 一样调用 localeCompare。
    return (a.name as string).localeCompare(b.name as string, 'zh-CN');
  });
}

function overallText(rows: readonly StatusPageRowLike[], coverage: Map<number, unknown>): string {
  if (rows.length === 0) return '暂无监控';
  const normal = rows.filter((row) => !coverage.has(Number(row.id)));
  if (normal.some((row) => row.status === 'down')) return '异常';
  if (normal.some((row) => row.status === 'pending')) return '检测中';
  if (normal.length === 0) return '维护中';
  return normal.some((row) => row.status === 'up') ? '正常' : '暂无监控';
}

function windowTouchesVisible(
  window: StatusPageWindowLike,
  rows: readonly StatusPageRowLike[],
): boolean {
  return rows.some((row) => windowCoversMonitor(window, row));
}

function renderWindowBanners(
  windows: readonly StatusPageWindowLike[],
  rows: readonly StatusPageRowLike[],
  nowMs: number,
): string {
  const active: string[] = [];
  const planned: string[] = [];
  for (const window of windows) {
    if (!windowTouchesVisible(window, rows)) continue;
    // 边界：store 窗口行的 startsAt/endsAt 为 ISO 文本列；Date.parse 同 base。
    const status = windowStatusOf(
      Date.parse(window.startsAt as string),
      Date.parse(window.endsAt as string),
      nowMs,
    );
    if (status === 'active') {
      active.push(
        '<section class="banner maint" aria-label="维护中">' +
          `<strong>维护中：${escapeHtml(window.title)}</strong>` +
          `<span class="meta">至 ${escapeHtml(formatLocalTime(window.endsAt))}</span></section>`,
      );
    } else if (status === 'upcoming') {
      planned.push(
        '<section class="banner plan" aria-label="计划维护">' +
          `<strong>计划维护：${escapeHtml(window.title)}</strong>` +
          `<span class="meta">开始于 ${escapeHtml(formatLocalTime(window.startsAt))}</span></section>`,
      );
    }
  }
  return `${active.join('')}${planned.join('')}`;
}

function renderEventCard(
  event: PublicEventLike,
  rows: readonly StatusPageRowLike[],
  { resolved = false }: { resolved?: boolean } = {},
): string {
  const scope = eventScopeLabel(event, rows);
  const timeText = resolved
    ? `恢复于 ${formatLocalTime(event.resolvedAt)}`
    : `更新于 ${formatLocalTime(event.latestAt)}`;
  return (
    '<article class="card event"><div class="row">' +
    `<span class="name">${escapeHtml(event.title)}</span>` +
    `<span class="status ${escapeHtml(event.status)}">${escapeHtml(eventStatusLabel(event.status))}</span>` +
    '</div>' +
    `<p class="meta">影响：${escapeHtml(scope)} · ${escapeHtml(timeText)}</p>` +
    (event.latestNote ? `<p class="note">${escapeHtml(event.latestNote)}</p>` : '') +
    '</article>'
  );
}

function renderEvents(events: readonly PublicEventLike[], rows: readonly StatusPageRowLike[]) {
  const active = events.filter((event) => event.status !== 'resolved');
  const resolved = events.filter((event) => event.status === 'resolved');
  const activeBlock = active.length
    ? `<section><h2>进行中事件</h2>${active.map((event) => renderEventCard(event, rows)).join('')}</section>`
    : '';
  const resolvedBlock = resolved.length
    ? `<section><h2>已恢复事件</h2>${resolved
        .map((event) => renderEventCard(event, rows, { resolved: true }))
        .join('')}</section>`
    : '';
  return { activeBlock, resolvedBlock };
}

function renderPage(
  rows: readonly StatusPageRowLike[],
  nowMs: number,
  dataStore: StatusPageStorePort,
): string {
  const windows =
    typeof dataStore.listMaintenanceWindows === 'function'
      ? dataStore.listMaintenanceWindows(nowMs)
      : [];
  const coverage = maintenanceCoverage(rows, windows, nowMs);
  const rawEvents =
    typeof dataStore.listPublicEvents === 'function' ? dataStore.listPublicEvents(nowMs) : [];
  const events = selectPublicEvents(rawEvents, nowMs);
  const { activeBlock, resolvedBlock } = renderEvents(events, rows);
  const sections = groupRows(rows).map(
    ([group, items]) =>
      `<section><h2>${escapeHtml(group)}</h2>${sortItems(items)
        .map((row) => renderItem(row, nowMs, dataStore, coverage.get(Number(row.id)) || null))
        .join('')}</section>`,
  );
  const content = rows.length === 0 ? '<p class="empty-state">暂无监控</p>' : sections.join('');
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex, nofollow"><title>服务状态</title>' +
    `<style>${STYLE}</style></head><body><main><h1>服务状态</h1>` +
    `<p class="overall">整体状态：${escapeHtml(overallText(rows, coverage))}</p>` +
    renderWindowBanners(windows, rows, nowMs) +
    activeBlock +
    content +
    resolvedBlock +
    '</main></body></html>'
  );
}

function sendPage(
  req: StatusPageRequest,
  res: unknown,
  status: number,
  html: string,
  extraHeaders: Record<string, string> = {},
): void {
  // 边界：外部面注入的原始响应包装（writeHead/end）；与 base 直接调用同一对象。
  const response = res as StatusPageResponse;
  const body = Buffer.from(html, 'utf8');
  response.writeHead(status, { ...PAGE_HEADERS, 'Content-Length': body.length, ...extraHeaders });
  response.end(req.method === 'HEAD' ? undefined : body);
}

function sendTooMany(req: StatusPageRequest, res: unknown, retryAfterSec: number): void {
  const seconds = Math.max(1, Math.ceil(retryAfterSec));
  sendPage(req, res, 429, RATE_LIMIT_HTML, { 'Retry-After': String(seconds) });
}
function notFound(req: StatusPageRequest, res: unknown): void {
  sendPage(req, res, 404, NOT_FOUND_HTML);
}

/** 供 3.0 公开路由在 URL 解析失败等场景输出与关闭/错误 token 相同的 404。 */
export function sendStatusPageNotFound(req: StatusPageRequest, res: unknown): void {
  notFound(req, res);
}

function readExpectedToken(settings: StatusPageSettingsLike, context: StatusPageContext): string {
  if (!settings.tokenCipher) return '';
  try {
    return context.decryptToken(settings.tokenCipher) || '';
  } catch {
    return '';
  }
}

function tokenMatches(req: StatusPageRequest, query: URLSearchParams, expected: string): boolean {
  if (!expected) return false;
  const fromQuery = typeof query?.get === 'function' ? query.get('token') : '';
  const fromHeader = req.headers?.['x-access-token'];
  const provided = typeof fromQuery === 'string' && fromQuery ? fromQuery : fromHeader;
  if (typeof provided !== 'string' || !provided) return false;
  return safeEqualText(provided, expected);
}

function isAuthorized(
  settings: StatusPageSettingsLike,
  req: StatusPageRequest,
  query: URLSearchParams,
  slug: string,
  context: StatusPageContext,
): boolean {
  if (!settings.enabled || !settings.slug) return false;
  if (!safeEqualText(String(slug), String(settings.slug))) return false;
  if (!settings.tokenRequired) return true;
  return tokenMatches(req, query, readExpectedToken(settings, context));
}

function parseSlug(pathname: unknown): string {
  if (typeof pathname !== 'string') return '';
  const prefix = SLUG_PREFIXES.find((item) => pathname.startsWith(item));
  if (!prefix) return '';
  const slug = pathname.slice(prefix.length);
  if (!slug || slug.includes('/')) return '';
  return slug;
}

function cacheKeyOf(settings: StatusPageSettingsLike): string {
  // 不含 token 明文；slug/tokenRequired/tokenCipher 变化（重置/轮换/开关）立即失效。
  return `${settings.slug}|${settings.tokenRequired ? 1 : 0}|${settings.tokenCipher}`;
}
function credentialFingerprint(
  req: StatusPageRequest,
  query: URLSearchParams,
  settings: StatusPageSettingsLike,
): string {
  if (!settings.tokenRequired) return '';
  const fromQuery = typeof query?.get === 'function' ? query.get('token') : '';
  const fromHeader = req.headers?.['x-access-token'];
  const provided =
    typeof fromQuery === 'string' && fromQuery
      ? fromQuery
      : typeof fromHeader === 'string' && fromHeader
        ? fromHeader
        : '';
  return provided ? crypto.createHash('sha256').update(provided).digest('hex') : '';
}
function syncNotFoundCache(cacheState: CacheState, settingsFp: string): void {
  if (cacheState.settingsFp === settingsFp) return;
  cacheState.settingsFp = settingsFp;
  cacheState.notFound.clear();
}
function getNotFoundCached(cacheState: CacheState, key: string, nowMs: number): string | null {
  const entry = cacheState.notFound.get(key);
  if (!entry) return null;
  if (nowMs >= entry.expiresAt) {
    cacheState.notFound.delete(key);
    return null;
  }
  return entry.html;
}
function storeNotFoundCached(cacheState: CacheState, key: string, nowMs: number): void {
  while (cacheState.notFound.size >= STATUS_PAGE_404_CACHE_MAX) {
    const oldest = cacheState.notFound.keys().next().value;
    if (oldest === undefined) break;
    cacheState.notFound.delete(oldest);
  }
  const expiresAt = nowMs + STATUS_PAGE_CACHE_TTL_MS;
  cacheState.notFound.set(key, { expiresAt, html: NOT_FOUND_HTML });
}
function renderPageCached({
  cacheState,
  settings,
  dataStore,
  nowMs,
  ttlMs,
}: {
  cacheState: CacheState;
  settings: StatusPageSettingsLike;
  dataStore: StatusPageStorePort;
  nowMs: number;
  ttlMs: number;
}): string {
  const key = cacheKeyOf(settings);
  if (cacheState.cache && cacheState.cache.key === key && nowMs < cacheState.cache.expiresAt) {
    return cacheState.cache.html;
  }
  const rows = dataStore.listStatusPageRows();
  const html = renderPage(rows, nowMs, dataStore);
  if (ttlMs > 0) cacheState.cache = { key, expiresAt: nowMs + ttlMs, html };
  return html;
}

async function handleStatusPage(
  req: StatusPageRequest,
  res: unknown,
  pathname: unknown,
  query: URLSearchParams,
  context: StatusPageContext,
): Promise<void> {
  const nowMs = context.now();
  // 限流先于方法/鉴权/任何 store/解密访问；全部 /status 路径与方法计数。
  const decision = context.limiter.consume(resolveClientIp(req), nowMs);
  if (!decision.allowed) {
    sendTooMany(req, res, decision.retryAfterSec);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    notFound(req, res);
    return;
  }
  const { dataStore, cacheTtlMs, cacheState } = context;
  const slug = parseSlug(pathname);
  const settings = dataStore.readStatusPageSettings();
  const settingsFp = `${cacheKeyOf(settings)}|${settings.enabled ? 1 : 0}`;
  syncNotFoundCache(cacheState, settingsFp);
  const pathHash = crypto
    .createHash('sha256')
    .update(typeof pathname === 'string' ? pathname : String(pathname ?? ''))
    .digest('hex');
  const key = `${settingsFp}|${pathHash}|${credentialFingerprint(req, query, settings)}`;
  const cached = getNotFoundCached(cacheState, key, nowMs);
  if (cached !== null) {
    sendPage(req, res, 404, cached);
    return;
  }
  if (!slug || !isAuthorized(settings, req, query, slug, context)) {
    storeNotFoundCached(cacheState, key, nowMs);
    notFound(req, res);
    return;
  }
  // 校验通过后才读取监控数据；状态页查询不读取/解密目标。
  sendPage(
    req,
    res,
    200,
    renderPageCached({ cacheState, settings, dataStore, nowMs, ttlMs: cacheTtlMs }),
  );
}

/** 创建公开状态页渲染器（store/decryptToken/now 注入）。 */
export function createMonitorStatusPageHandler(deps: MonitorStatusPageDeps = {}) {
  if (!deps.store || typeof deps.store.readStatusPageSettings !== 'function') {
    throw new Error('createMonitorStatusPageHandler 需要注入 store');
  }
  // 边界：Number.isFinite 通过即为数字；非数字与 base 一样回退默认 TTL。
  const cacheTtlMs = Number.isFinite(deps.cacheTtlMs)
    ? (deps.cacheTtlMs as number)
    : STATUS_PAGE_CACHE_TTL_MS;
  const context: StatusPageContext = {
    dataStore: deps.store,
    decryptToken: typeof deps.decryptToken === 'function' ? deps.decryptToken : () => null,
    now: typeof deps.now === 'function' ? (deps.now as () => number) : () => Date.now(),
    cacheTtlMs,
    cacheState: { cache: null, notFound: new Map(), settingsFp: '' },
    limiter:
      deps.limiter ||
      createFixedWindowLimiter({
        limit: STATUS_PAGE_RATE_LIMIT,
        windowMs: STATUS_PAGE_RATE_WINDOW_MS,
      }),
  };
  return async function monitorStatusPage(
    req: StatusPageRequest,
    res: unknown,
    pathname: unknown,
    query: URLSearchParams,
  ): Promise<void> {
    await handleStatusPage(req, res, pathname, query, context);
  };
}
