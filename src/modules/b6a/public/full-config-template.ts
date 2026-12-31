/*
 * 完整配置模板源获取（不可信输入）：
 * - 同实例 `/raw/<slug>`：内部读取 raw 文件聚合（kind=file/format=raw/enabled/未到期），
 *   按模板 URL 自带 token 走 raw 聚合既有访问密钥语义（不读外层请求凭据、不回退旧 token、
 *   不发起任何 HTTP 回环）；无可用成员/超 1 MiB/HTML → 失败。
 * - 外部 `http(s)://`：经统一安全出站（resolveSafeTarget + outboundFetch），
 *   手动逐跳重定向 ≤3 跳、每跳重新解析固定地址、整体超时 ≤10s、流式响应体 ≤1 MiB、
 *   非 2xx/HTML 失败；错误统一 FullConfigUnavailableError，不泄漏 URL/host/token/模板内容。
 * 密钥与模板正文不进日志/错误；contentHash 为模板原始字节 SHA-256（签名维度）。
 */
import { outboundFetch, resolveSafeTarget } from '../../../infra/outbound-http.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import type { ParsedFullConfigTemplate } from '../../b3b/aggregates/full-config.js';
import { sha256 } from './util.js';
import type { PublicAggregate, PublicAggregates } from './access.js';

export const FULL_CONFIG_MAX_BYTES = 1024 * 1024;
export const FULL_CONFIG_TIMEOUT_MS = 10_000;
export const FULL_CONFIG_MAX_REDIRECTS = 3;

export class FullConfigUnavailableError extends Error {
  constructor() {
    super('full_config_unavailable');
    this.name = 'FullConfigUnavailableError';
  }
}

export interface FullConfigTemplateResult {
  content: string;
  contentHash: string;
  lastModified: string;
}

export type FullConfigFetchImpl = (
  input: unknown,
  init: Record<string, unknown>,
) => Promise<unknown>;

export interface FullConfigTemplateDeps {
  aggregates: PublicAggregates;
  buildFile: (aggregate: PublicAggregate) => { content: string; lastModified?: string };
  fetchImpl?: FullConfigFetchImpl;
  resolveTarget?: (url: string) => Promise<URL>;
  now?: () => number;
  timeoutMs?: number;
  maxBytes?: number;
}

function unavailable(): FullConfigUnavailableError {
  return new FullConfigUnavailableError();
}

/** HTML 响应（忽略前导空白，大小写不敏感）按失败处理，不输出上游页面内容。 */
export function looksLikeHtmlTemplate(content: string): boolean {
  return /^<(?:!doctype|html|head|body)\b/i.test(content.trimStart());
}

function bytesOf(content: string): number {
  return Buffer.byteLength(content, 'utf8');
}

function resolveRawTemplate(
  deps: FullConfigTemplateDeps,
  parsed: Extract<ParsedFullConfigTemplate, { kind: 'raw' }>,
  maxBytes: number,
): FullConfigTemplateResult {
  const aggregate = deps.aggregates.findInternalBySlug(parsed.slug);
  if (
    !aggregate ||
    aggregate.kind !== 'file' ||
    aggregate.config?.format !== 'raw' ||
    !aggregate.enabled ||
    isAggregateExpired(aggregate.expiresAt)
  ) {
    throw unavailable();
  }
  const auth = deps.aggregates.accessKeyAuth;
  if (!auth) throw unavailable();
  const resolved = auth.resolve({
    aggregate,
    credentials: parsed.token ? [parsed.token] : [],
  });
  if (!resolved.allowed) throw unavailable();
  let built: { content: string; lastModified?: string };
  try {
    built = deps.buildFile(aggregate);
  } catch {
    throw unavailable();
  }
  const content = String(built?.content ?? '');
  if (!content.trim()) throw unavailable();
  if (bytesOf(content) > maxBytes) throw unavailable();
  if (looksLikeHtmlTemplate(content)) throw unavailable();
  return {
    content,
    contentHash: sha256(content),
    lastModified: String(built.lastModified || aggregate.updatedAt || ''),
  };
}

interface FetchLikeResponse {
  status?: number;
  headers?: { get?: (name: string) => string | null };
  body?: {
    getReader?: () => {
      read(): Promise<{ done?: boolean; value?: unknown }>;
      cancel?: () => Promise<unknown>;
    };
  } | null;
  text?: () => Promise<string>;
}

async function cancelBody(response: FetchLikeResponse | null | undefined): Promise<void> {
  try {
    await response?.body?.getReader?.().cancel?.();
  } catch {
    /* 清理失败不影响固定错误输出 */
  }
}

function headerOf(response: FetchLikeResponse, name: string): string {
  try {
    return String(response.headers?.get?.(name) || '').trim();
  } catch {
    return '';
  }
}

async function readBounded(
  response: FetchLikeResponse,
  maxBytes: number,
  deadline: number,
  now: () => number,
): Promise<string> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = typeof response.text === 'function' ? await response.text() : '';
    if (bytesOf(text) > maxBytes) throw unavailable();
    return text;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      if (now() > deadline) {
        await reader.cancel?.().catch(() => {});
        throw unavailable();
      }
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value instanceof Uint8Array ? value : new Uint8Array());
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel?.().catch(() => {});
        throw unavailable();
      }
      chunks.push(chunk);
    }
  } catch (err) {
    if (err instanceof FullConfigUnavailableError) throw err;
    throw unavailable();
  }
  return Buffer.concat(chunks).toString('utf8');
}

function relativeRedirect(location: string, base: URL): string {
  try {
    const raw = String(location || '').trim();
    if (!raw) throw unavailable();
    return new URL(raw, base.href).href;
  } catch {
    throw unavailable();
  }
}

interface ExternalState {
  fetchImpl: FullConfigFetchImpl;
  resolveTarget: (url: string) => Promise<URL>;
  now: () => number;
  deadline: number;
  maxBytes: number;
}

async function fetchExternalHop(
  state: ExternalState,
  url: string,
  signal: AbortSignal,
): Promise<{ content: string; lastModified: string } | { redirect: string }> {
  // 每跳重新解析并校验（私网/回环/元数据/协议/userinfo），返回固定地址的 URL。
  const safeUrl = await state.resolveTarget(url);
  const response = (await state.fetchImpl(safeUrl, {
    method: 'GET',
    headers: { accept: '*/*' },
    redirect: 'manual',
    signal,
  })) as FetchLikeResponse;
  const status = Number(response?.status) || 0;
  if (status >= 300 && status < 400) {
    const location = headerOf(response, 'location');
    await cancelBody(response);
    if (!location) throw unavailable();
    return { redirect: relativeRedirect(location, safeUrl) };
  }
  if (status < 200 || status >= 300) {
    await cancelBody(response);
    throw unavailable();
  }
  const declared = Number(headerOf(response, 'content-length') || 0);
  if (declared > state.maxBytes) {
    await cancelBody(response);
    throw unavailable();
  }
  const content = await readBounded(response, state.maxBytes, state.deadline, state.now);
  const lastModifiedRaw = Date.parse(headerOf(response, 'last-modified'));
  return {
    content,
    lastModified: Number.isFinite(lastModifiedRaw) ? new Date(lastModifiedRaw).toISOString() : '',
  };
}

async function resolveExternalTemplate(
  deps: FullConfigTemplateDeps,
  url: string,
  maxBytes: number,
): Promise<FullConfigTemplateResult> {
  const now = deps.now ?? Date.now;
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : FULL_CONFIG_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const state: ExternalState = {
    fetchImpl: deps.fetchImpl ?? (outboundFetch as unknown as FullConfigFetchImpl),
    resolveTarget: deps.resolveTarget ?? ((target: string) => resolveSafeTarget(target)),
    now,
    deadline: now() + timeoutMs,
    maxBytes,
  };
  try {
    let current = url;
    for (let redirects = 0; redirects <= FULL_CONFIG_MAX_REDIRECTS; redirects += 1) {
      if (now() > state.deadline) throw unavailable();
      const hop = await fetchExternalHop(state, current, controller.signal);
      if ('redirect' in hop) {
        if (redirects >= FULL_CONFIG_MAX_REDIRECTS) throw unavailable();
        current = hop.redirect;
        continue;
      }
      if (!hop.content.trim()) throw unavailable();
      if (looksLikeHtmlTemplate(hop.content)) throw unavailable();
      return {
        content: hop.content,
        contentHash: sha256(hop.content),
        lastModified: hop.lastModified,
      };
    }
    throw unavailable();
  } catch (err) {
    if (err instanceof FullConfigUnavailableError) throw err;
    throw unavailable();
  } finally {
    clearTimeout(timer);
    try {
      controller.abort();
    } catch {
      /* 已中止 */
    }
  }
}

/** 获取完整配置模板正文与内容哈希；任何失败统一抛 FullConfigUnavailableError。 */
export async function fetchFullConfigTemplate(
  deps: FullConfigTemplateDeps,
  parsed: ParsedFullConfigTemplate,
): Promise<FullConfigTemplateResult> {
  const maxBytes = Number(deps.maxBytes) > 0 ? Number(deps.maxBytes) : FULL_CONFIG_MAX_BYTES;
  if (parsed.kind === 'raw') return resolveRawTemplate(deps, parsed, maxBytes);
  return resolveExternalTemplate(deps, parsed.url, maxBytes);
}
