import { DEFAULT_TIMING } from './constants.js';

/*
 * 书源体检 timing 单例（S6-6b-2 自 src/book-source-checks.js 移出）。
 * timing 是唯一主状态；各域经 getTiming 活引用读取，set/reset 替换对象后域内立即生效
 * （禁止 import 期快照），与 base 的模块级 `let timing` 语义一致。
 */
let timing = { ...DEFAULT_TIMING };

export const getTiming = () => timing;

export function setBookSourceCheckTimingForTest(next = {}) {
  const merged = { ...timing };
  for (const key of Object.keys(DEFAULT_TIMING)) {
    if (Number.isFinite(next[key]) && next[key] >= 0) merged[key] = next[key];
  }
  timing = merged;
}

export function resetBookSourceCheckTimingForTest() {
  timing = { ...DEFAULT_TIMING };
}
