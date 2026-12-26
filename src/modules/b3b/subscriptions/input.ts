/*
 * B3b 订阅输入校验/归一化：严格 422 + fieldErrors；name 1–128 不含 / 与控制字符，
 * displayName ≤200，url 每行 ≤2048 http(s) 无 userinfo，content ≤4 MiB。
 * 引擎请求体字段与 2.10.2 的 Sub-Store 契约保持一致（camelCase）。
 */
import net from 'node:net';
import { HttpError } from '../../../infra/errors.js';
import { isBlockedHostname, isPrivateIp, normalizeHostname } from '../../../shared/net-guard.js';

const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝 C0/DEL
// 多行文本（remark/content）允许 \t \n \r，仍拒绝其余 C0/DEL 控制字符。
const MULTILINE_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 允许 \t \n \r，拒绝其余 C0/DEL
// 订阅 URL 仅允许换行（统一为 \n），禁止 \t 等其余 C0/DEL 控制字符。
const URL_CONTROL_PATTERN = /[\u0000-\u0009\u000b-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝 \t 等其余 C0/DEL，保留 \n
const NAME_MAX = 128;
const DISPLAY_NAME_MAX = 200;
const REMARK_MAX = 2000;
const URL_MAX = 64 * 1024;
const URL_LINE_MAX = 2048;
const CONTENT_MAX = 4 * 1024 * 1024;
const TOKEN_MIN = 16;
const TOKEN_MAX = 128;
const MERGE_SOURCES = new Set(['', 'localFirst', 'remoteFirst']);

export type SubscriptionPayload = {
  [key: string]: unknown;
  name?: string;
  displayName?: string;
  remark?: string;
  source?: string;
  url?: string;
  content?: string;
  ua?: string;
  subUserinfo?: string;
  noCache?: boolean;
  noFlow?: boolean;
  mergeSources?: string;
  tag?: string[];
  process?: unknown[];
};

export type AccessTokenChange = { clear?: boolean; token?: string };

/** 订阅来源三态的有效状态（source + mergeSources 组合；不新增 source 枚举）。 */
export type SubscriptionEffectiveState = {
  source: string;
  mergeSources: string;
  url: string;
  content: string;
};

interface ReadTextOptions {
  trim?: boolean;
  allowNewlines?: boolean;
}

function fail(field: string, message: string): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `body.${field}`, message }],
  });
}

function readText(
  input: Record<string, unknown>,
  field: string,
  max: number,
  { trim = false, allowNewlines = false }: ReadTextOptions = {},
): string | undefined {
  if (input[field] === undefined) return undefined;
  if (typeof input[field] !== 'string') throw fail(field, '必须是字符串');
  const value = trim ? input[field].trim() : input[field];
  if (value.length > max) throw fail(field, `不能超过 ${max} 个字符`);
  const control = allowNewlines
    ? MULTILINE_CONTROL_PATTERN.test(value)
    : CONTROL_PATTERN.test(value);
  if (control) throw fail(field, '不能包含控制字符');
  return value;
}

export function readSubscriptionName(
  input: Record<string, unknown>,
  { required = false }: { required?: boolean } = {},
): string | undefined {
  if (input.name === undefined) {
    if (required) throw fail('name', '订阅名称不能为空');
    return undefined;
  }
  if (typeof input.name !== 'string') throw fail('name', '订阅名称必须是字符串');
  const name = input.name.trim();
  if (!name) throw fail('name', '订阅名称不能为空');
  if (name.length > NAME_MAX) throw fail('name', `订阅名称不能超过 ${NAME_MAX} 个字符`);
  if (name.includes('/')) throw fail('name', '订阅名称不能包含 /');
  if (CONTROL_PATTERN.test(name)) throw fail('name', '订阅名称不能包含控制字符');
  return name;
}

/** URL 换行统一为 LF（\r\n 与单独 \r 均归一）。 */
function normalizeUrlLines(value: string): string {
  return String(value || '').replace(/\r\n?/g, '\n');
}

/** 入库/校验前的 URL 归一化：统一换行并拒绝非行分隔控制字符。 */
function normalizeUrl(value: string): string {
  const normalized = normalizeUrlLines(value);
  if (URL_CONTROL_PATTERN.test(normalized)) throw fail('url', '不能包含控制字符');
  return normalized;
}

function assertSubscriptionUrls(value: string): string[] {
  const lines = normalizeUrlLines(value)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const [index, line] of lines.entries()) {
    if (line.length > URL_LINE_MAX) {
      throw fail('url', `订阅地址第 ${index + 1} 行不能超过 ${URL_LINE_MAX} 个字符`);
    }
    let parsed: URL;
    try {
      parsed = new URL(line);
    } catch {
      throw fail('url', `订阅地址第 ${index + 1} 行不是合法的 URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw fail('url', `订阅地址第 ${index + 1} 行只支持 http/https`);
    }
    if (parsed.username || parsed.password) {
      throw fail('url', `订阅地址第 ${index + 1} 行不能包含账号密码`);
    }
    if (!parsed.hostname) throw fail('url', `订阅地址第 ${index + 1} 行缺少域名`);
    // 主机名统一去尾点/小写后再做本地域名与 IP 私网判定，防止 localhost. / x.local. 等绕过。
    const host = normalizeHostname(parsed.hostname);
    if (!host) throw fail('url', `订阅地址第 ${index + 1} 行缺少域名`);
    if (isBlockedHostname(host)) {
      throw fail('url', `订阅地址第 ${index + 1} 行指向本地网络，已阻止`);
    }
    if (net.isIP(host) > 0 && isPrivateIp(host)) {
      throw fail('url', `订阅地址第 ${index + 1} 行指向内网地址，已阻止`);
    }
  }
  return lines;
}

function readBoolean(input: Record<string, unknown>, field: string): boolean | undefined {
  if (input[field] === undefined) return undefined;
  if (typeof input[field] !== 'boolean') throw fail(field, '必须是布尔值');
  return input[field];
}

function readStringArray(
  input: Record<string, unknown>,
  field: string,
  maxItems: number,
): string[] | undefined {
  if (input[field] === undefined) return undefined;
  if (!Array.isArray(input[field])) throw fail(field, '必须是数组');
  if (input[field].length > maxItems) throw fail(field, `最多 ${maxItems} 项`);
  return input[field].map((item) => String(item ?? '').trim()).filter(Boolean);
}

function readMergeSources(input: Record<string, unknown>): string | undefined {
  if (input.mergeSources === undefined) return undefined;
  const value = String(input.mergeSources ?? '').trim();
  if (!MERGE_SOURCES.has(value)) throw fail('mergeSources', '未知的合并来源方式');
  return value;
}

function applyCommon(data: SubscriptionPayload, input: Record<string, unknown>): void {
  const displayName = readText(input, 'displayName', DISPLAY_NAME_MAX, { trim: true });
  if (displayName !== undefined) data.displayName = displayName;
  const remark = readText(input, 'remark', REMARK_MAX, { allowNewlines: true });
  if (remark !== undefined) data.remark = remark.trim();
  if (input.source !== undefined) {
    const source = String(input.source ?? '').trim();
    if (source !== 'local' && source !== 'remote') throw fail('source', '未知的订阅来源类型');
    data.source = source;
  }
  const rawUrl = readText(input, 'url', URL_MAX, { trim: true, allowNewlines: true });
  if (rawUrl !== undefined) {
    const url = normalizeUrl(rawUrl);
    data.url = url;
    if (url) assertSubscriptionUrls(url);
  }
  // 本地订阅内容是多行文本（YAML/配置）：允许换行/制表，仍拒绝其余控制字符。
  const content = readText(input, 'content', CONTENT_MAX, { allowNewlines: true });
  if (content !== undefined) {
    if (Buffer.byteLength(content, 'utf8') > CONTENT_MAX) {
      throw fail('content', '内容不能超过 4 MiB');
    }
    data.content = content;
  }
  const ua = readText(input, 'ua', 2000, { trim: true });
  if (ua !== undefined) data.ua = ua;
  const subUserinfo = readText(input, 'subUserinfo', 4000, { trim: true });
  if (subUserinfo !== undefined) data.subUserinfo = subUserinfo;
  for (const field of ['noCache', 'noFlow']) {
    const value = readBoolean(input, field);
    if (value !== undefined) data[field] = value;
  }
  const mergeSources = readMergeSources(input);
  if (mergeSources !== undefined) data.mergeSources = mergeSources;
  const tag = readStringArray(input, 'tag', 100);
  if (tag !== undefined) data.tag = tag;
  if (input.process !== undefined) {
    if (!Array.isArray(input.process)) throw fail('process', '处理流程必须是数组');
    if (input.process.length > 200) throw fail('process', '处理流程最多 200 项');
    data.process = input.process;
  }
}

function validateEffectiveContent(content: string): void {
  if (content.length > CONTENT_MAX) throw fail('content', `不能超过 ${CONTENT_MAX} 个字符`);
  if (Buffer.byteLength(content, 'utf8') > CONTENT_MAX) {
    throw fail('content', '内容不能超过 4 MiB');
  }
  if (MULTILINE_CONTROL_PATTERN.test(content)) throw fail('content', '不能包含控制字符');
}

function validateEffectiveUrl(url: string): void {
  const normalized = normalizeUrl(url);
  if (normalized.length > URL_MAX) throw fail('url', `不能超过 ${URL_MAX} 个字符`);
  assertSubscriptionUrls(normalized);
}

/** 服务端最终校验：对合并后的有效状态做完整性/URL/内容/优先级校验。 */
export function validateSubscriptionState(state: SubscriptionEffectiveState): void {
  const { source, mergeSources, url, content } = state;
  if (mergeSources && source === 'local') {
    throw fail('mergeSources', '本地内容模式不能配置合并来源');
  }
  if (url) validateEffectiveUrl(url);
  validateEffectiveContent(content);
  if (mergeSources) {
    if (!url) throw fail('url', '合并来源必须填写订阅地址');
    if (!content.trim()) throw fail('content', '合并来源必须填写本地内容');
    return;
  }
  if (source === 'remote' && !url) throw fail('url', '远程订阅必须填写订阅地址');
}

function rawSource(value: unknown): string {
  return value === 'local' ? 'local' : 'remote';
}

function rawMergeSources(value: unknown): string {
  return value === 'localFirst' || value === 'remoteFirst' ? value : '';
}

function rawText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 更新：把提交 patch 与既有 raw 合并为最终有效状态（未提交字段沿用 raw）。 */
export function effectiveSubscriptionState(
  raw: Record<string, unknown> = {},
  patch: SubscriptionPayload = {},
): SubscriptionEffectiveState {
  return {
    source: patch.source !== undefined ? patch.source : rawSource(raw.source),
    mergeSources:
      patch.mergeSources !== undefined ? patch.mergeSources : rawMergeSources(raw.mergeSources),
    url: patch.url !== undefined ? patch.url : normalizeUrlLines(rawText(raw.url).trim()),
    content: patch.content !== undefined ? patch.content : rawText(raw.content),
  };
}

/** 创建/预览/更新共用的归一化；create 时必须带 name，并校验最终有效状态。 */
export function normalizeSubscriptionInput(
  input: Record<string, unknown> = {},
  { create = false }: { create?: boolean } = {},
): SubscriptionPayload {
  const data: SubscriptionPayload = {};
  const name = readSubscriptionName(input, { required: create });
  if (name !== undefined) data.name = name;
  applyCommon(data, input);
  if (create) {
    data.source = data.source || 'remote';
    data.process = data.process || [];
    validateSubscriptionState({
      source: data.source,
      mergeSources: data.mergeSources || '',
      url: data.url || '',
      content: data.content || '',
    });
  }
  return data;
}

/** token 写语义：clearAccessToken 优先；空/未提供=保留；非空须 16–128。 */
export function readAccessTokenChange(
  input: Record<string, unknown> = {},
): AccessTokenChange | null {
  if (input.clearAccessToken === true) return { clear: true };
  if (input.accessToken === undefined || input.accessToken === null) return null;
  if (typeof input.accessToken !== 'string') throw fail('accessToken', '访问密钥必须是字符串');
  const token = input.accessToken.trim();
  if (!token) return null;
  if (token.length < TOKEN_MIN || token.length > TOKEN_MAX) {
    throw fail('accessToken', `访问密钥需为 ${TOKEN_MIN}–${TOKEN_MAX} 个字符`);
  }
  return { token };
}
