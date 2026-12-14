import crypto from 'node:crypto';
import { HttpError } from '../../../infra/errors.js';
import { normalizeTvboxSpec } from './shared-deps.js';
import type { TvboxSpecResult } from '../normalize/spec.js';

/*
 * TVBox 配置内容解析（S6-6b-2 自 src/tvbox.js 移出）：明文 JSON、2423 AES 加密、
 * Base64 JSON 与宽松 JSON（BOM/整行注释/字符串内控制字符）。异常文案与求值顺序不变。
 */

/** 站点视图：消费方只读取 key/name/api 等固定字段。 */
export type TvboxSiteView = {
  key?: unknown;
  name?: unknown;
  api?: unknown;
  [key: string]: unknown;
};

/** 直播源视图：消费方只读取 name/url/group 等固定字段。 */
export type TvboxLiveView = {
  name?: unknown;
  url?: unknown;
  group?: unknown;
  [key: string]: unknown;
};

/** 解析后的 TVBox 配置文档视图：消费方按 urls/sites/lives/parses 读取并保留任意顶层字段。 */
export type TvboxConfigDocument = {
  urls: unknown[];
  sites?: TvboxSiteView[];
  lives?: TvboxLiveView[];
  parses?: unknown[];
  [key: string]: unknown;
};

export type TvboxPayloadKind = 'plain' | '2423' | 'base64';

export type DecodedTvboxPayload = { kind: TvboxPayloadKind; text: string };

export function parseTvboxSpecContent(content: unknown): TvboxSpecResult {
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    return normalizeTvboxSpec(content);
  }
  return normalizeTvboxSpec(String(content ?? ''));
}

/** 识别明文 JSON、2423 AES 加密和 Base64 JSON。 */
export function decodeTvboxPayload(input: unknown): DecodedTvboxPayload {
  const text = String(input ?? '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (!text) throw new HttpError(502, '源返回了空内容');

  if (
    text.startsWith('{') ||
    text.startsWith('[') ||
    text.startsWith('//') ||
    text.startsWith('#')
  ) {
    return { kind: 'plain', text };
  }

  const decrypted = tryDecrypt2423(text);
  if (decrypted !== null) return { kind: '2423', text: decrypted };

  const base64 = tryDecodeBase64Json(text);
  if (base64 !== null) return { kind: 'base64', text: base64 };

  throw new HttpError(502, '无法识别的 TVBox 配置格式（支持明文 JSON、2423 加密和 Base64 JSON）');
}

/**
 * 部分第三方 TVBox 配置会在字符串里直接写入换行、制表符等控制字符。
 * 标准 JSON 只允许它们以转义形式出现；这里仅在字符串内部转义，
 * 不改动字符串外的空白与结构。
 */
function repairJsonStringControls(source: string): string | null {
  let out = '';
  let inString = false;
  let escaped = false;
  let changed = false;

  for (const ch of source) {
    // 边界：for..of 字符至少含一个码元，codePointAt(0) 运行期必有值。
    const code = ch.codePointAt(0) as number;
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      escaped = false;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (code < 0x20) {
      changed = true;
      if (code === 0x08) out += '\\b';
      else if (code === 0x09) out += '\\t';
      else if (code === 0x0a) out += '\\n';
      else if (code === 0x0c) out += '\\f';
      else if (code === 0x0d) out += '\\r';
      else out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }

  return changed ? out : null;
}

/** 通用宽松 JSON 解析：允许 BOM、整行注释和字符串内未转义的控制字符。 */
export function parseJsonDocument(text: unknown, label = 'JSON'): TvboxConfigDocument {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const candidates: string[] = [];
  const addCandidate = (value: string) => {
    if (value !== null && value !== undefined && !candidates.includes(value)) {
      candidates.push(value);
    }
  };

  addCandidate(source);
  const cleaned = source
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trimStart();
      return !trimmed.startsWith('//') && !trimmed.startsWith('#');
    })
    .join('\n');
  addCandidate(cleaned);
  for (const candidate of [source, cleaned]) {
    const repaired = repairJsonStringControls(candidate);
    if (repaired !== null) addCandidate(repaired);
  }

  let firstError: { message?: unknown } | null = null;
  for (const candidate of candidates) {
    try {
      // 边界：上游 JSON 字符串解析结果，base 原样返回；消费方按 TvboxConfigDocument 视图读取。
      return JSON.parse(candidate) as TvboxConfigDocument;
    } catch (err) {
      // 异常对象边界：只读取 JSON.parse 的既有 message 文案。
      if (!firstError) firstError = err as { message?: unknown };
    }
  }
  throw new HttpError(
    502,
    `${label}不是合法 JSON：${firstError ? firstError.message : '无法解析'}`,
  );
}

export function parseTvboxJson(text: unknown, label = 'TVBox 配置'): TvboxConfigDocument {
  return parseJsonDocument(text, label);
}

function tryDecrypt2423(text: string): string | null {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 64 || compact.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(compact)) {
    return null;
  }

  let raw: Buffer;
  try {
    raw = Buffer.from(compact, 'hex');
  } catch {
    return null;
  }
  if (raw.length < 32 || raw[0] !== 0x24 || raw[1] !== 0x23) return null; // "$#"

  const marker = raw.indexOf(Buffer.from('#$'), 2);
  if (marker <= 2 || marker + 2 >= raw.length - 13) return null;

  const key = raw.subarray(2, marker).toString('utf8');
  const iv = raw.subarray(raw.length - 13).toString('utf8');
  const ciphertext = raw.subarray(marker + 2, raw.length - 13);
  if (!ciphertext.length || ciphertext.length % 16 !== 0) return null;

  try {
    const keyBuffer = Buffer.from((key + '0'.repeat(16)).slice(0, 16), 'utf8');
    const ivBuffer = Buffer.from((iv + '0'.repeat(16)).slice(0, 16), 'utf8');
    const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuffer, ivBuffer);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain.replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

function tryDecodeBase64Json(text: string): string | null {
  const compact = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (compact.length < 16 || compact.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null;
  const padded = compact.padEnd(compact.length + ((4 - (compact.length % 4)) % 4), '=');
  let decoded: string;
  try {
    decoded = Buffer.from(padded, 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trim();
  } catch {
    return null;
  }
  return decoded.startsWith('{') ? decoded : null;
}
