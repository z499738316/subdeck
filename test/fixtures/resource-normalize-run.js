/*
 * S4-5 特征测试的执行与序列化工具：把 normalizeResourceInput 的完整返回值编码成单行 JSON
 * 字符串（保留 key 顺序；undefined 用占位对象表示）。随机 slug 掩码为 <random>（同时记录
 * 是否符合 `<prefix>-<8 位 base36>`）；超过 4096 字符的 content 只记录长度与 sha256 前缀，
 * 控制快照体量。
 */
import { createHash } from 'node:crypto';
import { CASE_GROUPS_A } from './resource-normalize-cases-a.js';
import { CASE_GROUPS_B } from './resource-normalize-cases-b.js';

export const ALL_CASES = [...CASE_GROUPS_A, ...CASE_GROUPS_B].flatMap((group) => group());
export const RANDOM_SLUG = /^[a-z]+(?:-[a-z]+)?-[0-9a-z]{8}$/;
const BIG_CONTENT = 4096;

function encodeLeaf(value) {
  if (value === undefined) return { $undef: true };
  return value;
}

export function encode(value) {
  return JSON.stringify(value, (_key, item) => encodeLeaf(item));
}

function reviveNode(node) {
  if (Array.isArray(node)) return node.map(reviveNode);
  if (!node || typeof node !== 'object') return node;
  if (node.$undef === true) return undefined;
  const out = {};
  for (const [key, item] of Object.entries(node)) out[key] = reviveNode(item);
  return out;
}

export function decode(text) {
  return reviveNode(JSON.parse(text));
}

export function digest(text) {
  const sha = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
  return { $len: text.length, $bytes: Buffer.byteLength(text, 'utf8'), $sha: sha };
}

/** 返回可比较的结果：随机 slug、超长 content 已替换为占位值（原结果不被修改）。 */
export function comparable(item, result) {
  if (!result?.value) return result;
  const value = { ...result.value };
  if (item.randomSlug) {
    value.slug = RANDOM_SLUG.test(value.slug) ? '<random>' : `<bad:${value.slug}>`;
  }
  if (typeof value.content === 'string' && value.content.length > BIG_CONTENT) {
    value.content = digest(value.content);
  }
  return { ...result, value };
}

/** 逐个用例调用；返回 Map<id, { result, inputSame, existingSame }>，入参前后用编码串比较。 */
export function computeAll(normalize) {
  const results = new Map();
  for (const item of ALL_CASES) {
    const existing = item.existing ?? null;
    const inputBefore = encode(item.input);
    const existingBefore = encode(existing);
    let result;
    try {
      result = existing ? normalize(item.input, existing) : normalize(item.input);
    } catch (error) {
      result = { throws: String(error?.message || error) };
    }
    results.set(item.id, {
      raw: result,
      result: comparable(item, result),
      inputSame: encode(item.input) === inputBefore,
      existingSame: encode(existing) === existingBefore,
    });
  }
  return results;
}
