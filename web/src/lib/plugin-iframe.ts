/** 插件 iframe 页面 URL/query/sandbox 与 postMessage 协议构造（纯函数，不含任何 token）。 */

export const PLUGIN_IFRAME_SANDBOX = 'allow-scripts allow-forms allow-modals allow-downloads';

export interface PluginUiUrlInput {
  basePath: string;
  pluginId: string;
  entry: string;
  theme: 'dark' | 'light';
  lang: string;
  nonce: string;
}

export function normalizeBasePath(value: string): string {
  const trimmed = String(value || '').replace(/\/+$/, '');
  return trimmed === '/' ? '' : trimmed;
}

export function encodePluginUiPath(entry: string): string {
  const segments = String(entry || '')
    .split('/')
    .filter(Boolean);
  if (!segments.length) return '';
  return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

/** 一次性握手 nonce（仅通过 query 传递）与宿主下发的文档级会话密钥生成器（非访问令牌）。 */
export function generateHandshakeNonce(): string {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('安全随机数不可用');
  }
  const bytes = new Uint8Array(16);
  cryptoObj.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function buildPluginUiUrl(input: PluginUiUrlInput): string {
  const base = normalizeBasePath(input.basePath);
  const entry = encodePluginUiPath(input.entry);
  const query = new URLSearchParams({
    theme: input.theme,
    lang: input.lang || 'zh-CN',
    pluginId: input.pluginId,
    basePath: base,
    embedded: '1',
    nonce: input.nonce,
  });
  return `${base}/plugin-ui/${encodeURIComponent(input.pluginId)}/${entry}?${query.toString()}`;
}

export interface SubdeckInitPayload {
  theme: 'dark' | 'light';
  lang: string;
  pluginId: string;
  basePath: string;
  embedded: true;
  /** 宿主在首次握手后下发的文档级一次性会话密钥（不经 URL），后续请求须回传。 */
  sessionKey: string;
}

export function initMessage(payload: SubdeckInitPayload) {
  return { source: 'subdeck', type: 'subdeck:init', payload };
}

export function themeMessage(theme: 'dark' | 'light') {
  return { source: 'subdeck', type: 'subdeck:theme', payload: { theme } };
}

export function tokenMessage(token: string, expiresAt: string) {
  return { source: 'subdeck', type: 'subdeck:token', payload: { token, expiresAt } };
}

/** 只接受来自当前 iframe 且 origin 为 opaque('null') 的消息；外部页面导航后不再签发 token。 */
export function isTrustedPluginMessageEvent(
  event: { source?: unknown; origin?: unknown },
  frameWindow: unknown,
): boolean {
  return Boolean(frameWindow) && event.source === frameWindow && event.origin === 'null';
}

export type PluginMessageType = 'subdeck:ready' | 'subdeck:token-request' | 'subdeck:theme-request';

export interface ParsedPluginMessage {
  type: PluginMessageType;
  nonce: string;
  sessionKey?: string;
}

const NONCE_PATTERN = /^[0-9a-f]{32}$/;

export function parsePluginMessage(data: unknown): ParsedPluginMessage | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record.source !== 'plugin') return null;
  const type = record.type;
  if (
    type !== 'subdeck:ready' &&
    type !== 'subdeck:token-request' &&
    type !== 'subdeck:theme-request'
  ) {
    return null;
  }
  if (typeof record.nonce !== 'string' || !NONCE_PATTERN.test(record.nonce)) return null;
  if (type === 'subdeck:ready') return { type, nonce: record.nonce };
  if (typeof record.sessionKey !== 'string' || !NONCE_PATTERN.test(record.sessionKey)) {
    return null;
  }
  return { type, nonce: record.nonce, sessionKey: record.sessionKey };
}
