/*
 * 外部 MCP 双指纹（Phase 4 批 7 / F9，Q-01 / Q-02）：
 * - tool_fingerprint：SHA-256 规范 JSON { name, callName, inputSchema,
 *   annotations: { readOnlyHint, destructiveHint } }（不含 title/description；
 *   键序确定性、缺失归一、严格布尔语义）；
 * - state_fingerprint：SHA-256 规范 JSON { server: { transport, config_cipher_hash,
 *   enabled, updated_at }, pref: { enabled, updated_at } }（由 MCP 端口不解密计算）。
 * 全部 64 位小写 hex。
 */
import { createHash } from 'node:crypto';
import { strictAnnotationBooleans } from './readonly.js';

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 递归规范化：对象键排序；null-prototype 承接（防 __proto__ 污染）；undefined 省略。 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (isRecord(value)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child === undefined) continue;
      out[key] = canonicalize(child);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value === 'function' || typeof value === 'symbol') return null;
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value)) ?? 'null';
}

export interface ToolFingerprintInput {
  name: string;
  callName: string;
  inputSchema: unknown;
  annotations: unknown;
}

/** 工具定义指纹（Q-02）：不覆盖 title/description/revision 等展示字段。 */
export function toolFingerprint(input: ToolFingerprintInput): string {
  const schema = isRecord(input.inputSchema) ? input.inputSchema : {};
  const annotations = strictAnnotationBooleans(input.annotations);
  const canonical = {
    name: input.name,
    callName: input.callName,
    inputSchema: schema,
    annotations: {
      readOnlyHint: annotations.readOnlyHint,
      destructiveHint: annotations.destructiveHint,
    },
  };
  return sha256Hex(canonicalJson(canonical));
}

export interface StateFingerprintInput {
  server: {
    transport: unknown;
    config_cipher: unknown;
    enabled: unknown;
    updated_at: unknown;
  };
  pref: {
    enabled: unknown;
    updated_at: unknown;
  };
}

/** 服务器/开关状态指纹（Q-01）：由 MCP 端口不解密计算（config_cipher 只取字符串哈希）。 */
export function stateFingerprint(input: StateFingerprintInput): string {
  const cipher = typeof input.server.config_cipher === 'string' ? input.server.config_cipher : '';
  const canonical = {
    server: {
      transport: String(input.server.transport ?? ''),
      config_cipher_hash: sha256Hex(cipher),
      enabled: Number(input.server.enabled) === 1 || input.server.enabled === true,
      updated_at: String(input.server.updated_at ?? ''),
    },
    pref: {
      enabled: Number(input.pref.enabled) === 1 || input.pref.enabled === true,
      updated_at: String(input.pref.updated_at ?? ''),
    },
  };
  return sha256Hex(canonicalJson(canonical));
}
