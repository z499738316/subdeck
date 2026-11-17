/*
 * normalizeAggregateInput 特征测试的执行顺序（S4-3）：测试文件与一次性期望值生成脚本共用。
 * 顺序固定：seedBase → 「还没有书源合集」用例 → seedBookSources → 其余全部用例。
 */
import { runCase, seedBase, seedBookSources } from './aggregate-normalize-characterization.js';
import {
  COMMON_CASES,
  RULES_CASES,
  SUBSTORE_CASES,
  TVBOX_CASES,
} from './aggregate-normalize-characterization-cases-a.js';
import {
  AI_CASES,
  BOOK_CASES,
  BOOK_EMPTY_CASES,
  KEY_CASES,
  PROFILE_CASES,
} from './aggregate-normalize-characterization-cases-b.js';

export const LATER_CASES = [
  ...COMMON_CASES,
  ...SUBSTORE_CASES,
  ...RULES_CASES,
  ...TVBOX_CASES,
  ...AI_CASES,
  ...BOOK_CASES,
  ...PROFILE_CASES,
  ...KEY_CASES,
];
export const ALL_CASES = [...BOOK_EMPTY_CASES, ...LATER_CASES];

function runGroup(normalize, cases, generated, out) {
  for (const testCase of cases) {
    out.set(testCase.id, { testCase, ...runCase(normalize, testCase, generated) });
  }
}

/** 返回 Map<id, { testCase, result, rawResult, existingMutated }>，按执行顺序。 */
export function computeAll({ normalize, insertResource }) {
  const generated = new Set();
  const out = new Map();
  seedBase(insertResource);
  runGroup(normalize, BOOK_EMPTY_CASES, generated, out);
  seedBookSources(insertResource);
  runGroup(normalize, LATER_CASES, generated, out);
  return out;
}
