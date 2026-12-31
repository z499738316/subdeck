/*
 * 外部 MCP inputSchema 基础边界（Phase 4 批 7 / F9，Q-18）：
 * 整 schema 序列化 UTF-8 ≤16 KiB、递归键数 ≤64、深度 ≤8；根必须为普通对象。
 * 端口投影用本函数在跨域边界前做有界判断（不满足时不传 schema 对象）；
 * 受控子集清洗与属性名黑名单在 ai-workbench/external/schema.ts 完成。
 */
import {
  EXTERNAL_SCHEMA_MAX_BYTES,
  EXTERNAL_SCHEMA_MAX_DEPTH,
  EXTERNAL_SCHEMA_MAX_KEYS,
} from './constants.js';

export interface SchemaBoundsResult {
  ok: boolean;
  bytes: number;
  keys: number;
  depth: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface BoundsWalk {
  keys: number;
  depth: number;
  over: boolean;
}

function walk(value: unknown, level: number, state: BoundsWalk): void {
  if (state.over) return;
  if (Array.isArray(value)) {
    if (level > state.depth) state.depth = level;
    if (level > EXTERNAL_SCHEMA_MAX_DEPTH) {
      state.over = true;
      return;
    }
    for (const item of value) walk(item, level + 1, state);
    return;
  }
  if (isPlainObject(value)) {
    if (level > state.depth) state.depth = level;
    if (level > EXTERNAL_SCHEMA_MAX_DEPTH) {
      state.over = true;
      return;
    }
    for (const key of Object.keys(value)) {
      state.keys += 1;
      if (state.keys > EXTERNAL_SCHEMA_MAX_KEYS) {
        state.over = true;
        return;
      }
      walk(value[key], level + 1, state);
      if (state.over) return;
    }
  }
}

/** 判断 inputSchema 是否满足基础边界（根普通对象、字节/键数/深度上限）。 */
export function schemaBounds(inputSchema: unknown): SchemaBoundsResult {
  if (!isPlainObject(inputSchema)) return { ok: false, bytes: 0, keys: 0, depth: 0 };
  let serialized: string;
  try {
    serialized = JSON.stringify(inputSchema) ?? '';
  } catch {
    return { ok: false, bytes: 0, keys: 0, depth: 0 };
  }
  const bytes = new TextEncoder().encode(serialized).length;
  const state: BoundsWalk = { keys: 0, depth: 0, over: false };
  walk(inputSchema, 1, state);
  const ok = !state.over && bytes <= EXTERNAL_SCHEMA_MAX_BYTES;
  return { ok, bytes, keys: state.keys, depth: state.depth };
}
