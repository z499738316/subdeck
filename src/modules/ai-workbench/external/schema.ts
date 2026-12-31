/*
 * 外部 MCP inputSchema 受控子集清洗与属性名黑名单（Phase 4 批 7 / F9，Q-04 / R-06）：
 * - 仅保留受控子集关键字：type / properties / required / items / enum / minimum / maximum /
 *   minItems / maxItems / minLength / maxLength / additionalProperties / description；
 *   其余关键字（default / examples / $comment / $ref / patternProperties 等）丢弃；
 * - 任意深度属性名命中内部 FORBIDDEN_SCHEMA_PROPERTY_ROOTS（schema-rules.ts 同一黑名单
 *   经 forbiddenSchemaPropertyName）或 __proto__ / constructor / prototype → schema_invalid；
 * - 每层 description 清洗 ≤200；清洗后整 schema 序列化 ≤16 KiB、键 ≤64、深度 ≤8；不满足 fail-closed。
 */
import { schemaBounds } from '../../../shared/external-mcp/schema-bounds.js';
import {
  cleanSchemaDescription,
  invalidSchemaPropertyName,
  isProtoKey,
} from '../../../shared/external-mcp/text.js';
import { forbiddenSchemaPropertyName } from '../schema-rules.js';

const ALLOWED_TYPES: ReadonlySet<string> = new Set([
  'object',
  'array',
  'string',
  'integer',
  'number',
  'boolean',
  'null',
]);
const MAX_ENUM_ITEMS = 64;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function forbiddenPropertyName(name: string): boolean {
  if (isProtoKey(name)) return true;
  if (forbiddenSchemaPropertyName(name) !== undefined) return true;
  // 批次 9 F9 m-03：属性名剥控制/不可见字符并限长（≤64 码点），不满足即 schema_invalid（失败关闭）。
  return invalidSchemaPropertyName(name);
}

interface ScanState {
  ok: boolean;
}

/** 任意深度属性名黑名单扫描（只扫描 properties 的键与 required 条目；受控子集外关键字随后丢弃）。 */
function scanForbidden(node: unknown, state: ScanState): void {
  if (!state.ok || !isPlainObject(node)) return;
  const properties = isPlainObject(node.properties) ? node.properties : null;
  if (properties) {
    for (const [key, child] of Object.entries(properties)) {
      if (forbiddenPropertyName(key)) {
        state.ok = false;
        return;
      }
      scanForbidden(child, state);
      if (!state.ok) return;
    }
  }
  const required = Array.isArray(node.required) ? node.required : [];
  for (const key of required) {
    if (typeof key !== 'string') continue;
    if (forbiddenPropertyName(key)) {
      state.ok = false;
      return;
    }
  }
  if (isPlainObject(node.items)) scanForbidden(node.items, state);
}

function cleanEnum(value: unknown): unknown[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > MAX_ENUM_ITEMS) return null;
  const out: unknown[] = [];
  for (const item of value) {
    if (item === null || ['string', 'number', 'boolean'].includes(typeof item)) out.push(item);
    else return null;
  }
  return out;
}

function cleanNode(node: unknown): Record<string, unknown> | null {
  if (!isPlainObject(node)) return null;
  const out: Record<string, unknown> = {};
  if (node.type !== undefined) {
    if (typeof node.type !== 'string' || !ALLOWED_TYPES.has(node.type)) return null;
    out.type = node.type;
  }
  if (isPlainObject(node.properties)) {
    const props: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node.properties)) {
      const cleanedChild = cleanNode(child);
      if (cleanedChild === null) return null;
      props[key] = cleanedChild;
    }
    out.properties = props;
  }
  if (Array.isArray(node.required)) {
    const required: string[] = [];
    for (const key of node.required) {
      if (typeof key !== 'string') return null;
      required.push(key);
    }
    if (required.length > 0) {
      if (!isPlainObject(out.properties)) return null;
      const propMap = out.properties as Record<string, unknown>;
      for (const key of required) {
        if (!Object.hasOwn(propMap, key)) return null;
      }
      out.required = required;
    }
  }
  if (node.items !== undefined) {
    const cleanedItems = cleanNode(node.items);
    if (cleanedItems === null) return null;
    out.items = cleanedItems;
  }
  if (node.enum !== undefined) {
    const cleanedEnum = cleanEnum(node.enum);
    if (cleanedEnum === null) return null;
    out.enum = cleanedEnum;
  }
  for (const key of ['minimum', 'maximum'] as const) {
    if (typeof node[key] === 'number' && Number.isFinite(node[key])) out[key] = node[key];
  }
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength'] as const) {
    if (typeof node[key] === 'number' && Number.isInteger(node[key]) && node[key] >= 0) {
      out[key] = node[key];
    }
  }
  if (typeof node.description === 'string')
    out.description = cleanSchemaDescription(node.description);
  if (out.type === 'object' || out.properties !== undefined) {
    // 受控子集封闭：外部对象一律拒绝未知键（additionalProperties 恒 false）。
    out.additionalProperties = false;
  }
  return out;
}

export type CleanSchemaResult = { ok: true; schema: Record<string, unknown> } | { ok: false };

/** 清洗/校验外部 inputSchema；失败即 schema_invalid（不可授权、运行 external_unavailable）。 */
export function cleanExternalSchema(inputSchema: unknown): CleanSchemaResult {
  if (!isPlainObject(inputSchema)) return { ok: false };
  if (!schemaBounds(inputSchema).ok) return { ok: false };
  const scan: ScanState = { ok: true };
  scanForbidden(inputSchema, scan);
  if (!scan.ok) return { ok: false };
  const cleaned = cleanNode(inputSchema);
  if (cleaned === null) return { ok: false };
  if (cleaned.type !== undefined && cleaned.type !== 'object') return { ok: false };
  if (cleaned.type === undefined) cleaned.type = 'object';
  if (!isPlainObject(cleaned.properties)) cleaned.properties = {};
  cleaned.additionalProperties = false;
  const recheck = schemaBounds(cleaned);
  if (!recheck.ok) return { ok: false };
  return { ok: true, schema: cleaned };
}
