/*
 * S4-4 特征测试的执行与序列化工具：把 normalizeAiModelConfig 的完整返回值编码成
 * 单行 JSON 字符串（保留 key 顺序；undefined、非有限数字与 -0 用占位对象表示），
 * 期望文件里每个用例只占一行，便于控制快照体量。
 */
import { CASE_GROUPS_A } from './ai-config-normalize-cases.js';
import { CASE_GROUPS_B } from './ai-config-normalize-cases-b.js';

export const ALL_CASES = [...CASE_GROUPS_A, ...CASE_GROUPS_B].flatMap((group) => group());

function encodeLeaf(value) {
  if (value === undefined) return { $undef: true };
  if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) {
    return { $num: Object.is(value, -0) ? '-0' : String(value) };
  }
  return value;
}

export function encode(value) {
  return JSON.stringify(value, (_key, item) => encodeLeaf(item));
}

function reviveNode(node) {
  if (Array.isArray(node)) return node.map(reviveNode);
  if (!node || typeof node !== 'object') return node;
  if (node.$undef === true) return undefined;
  if (typeof node.$num === 'string') return node.$num === '-0' ? -0 : Number(node.$num);
  const out = {};
  for (const [key, item] of Object.entries(node)) out[key] = reviveNode(item);
  return out;
}

export function decode(text) {
  return reviveNode(JSON.parse(text));
}

/** 逐个用例调用；返回 Map<id, { result, existingBefore, existingAfter }>。 */
export function computeAll(normalize) {
  const results = new Map();
  for (const item of ALL_CASES) {
    const existing = item.existing ?? null;
    const existingBefore = encode(existing);
    let result;
    try {
      result = normalize(item.input, existing, item.opts);
    } catch (error) {
      result = { throws: String(error?.message || error) };
    }
    results.set(item.id, { result, existingBefore, existingAfter: encode(existing) });
  }
  return results;
}
