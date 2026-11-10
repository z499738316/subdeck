// 等值检查输出侧的公开跨度跳过：命中区间完整落在严格哨兵/公开 MIME/模型名/
// UA/枚举/路由/scheme 内才跳过，跨边界仍算残留。R9 拆出独立模块控制主文件规模。
import { buildMultiMatcher } from './multi-match.mjs';
import { STRICT_SENTINEL_SPAN_PATTERNS } from './sentinel.mjs';

function collectPublicSpans(text, matcher) {
  const spans = [];
  for (const pattern of STRICT_SENTINEL_SPAN_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      spans.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  // 公开词表统一小写；只有 lower 后长度不变时才用位置映射（ASCII 安全）。
  const lower = text.toLowerCase();
  if (lower.length === text.length) {
    matcher.match(lower, (word, start, end) => spans.push({ start, end }));
  }
  return spans;
}

function isCoveredByPublicSpan(spans, start, end) {
  for (const span of spans) {
    if (span.start <= start && span.end >= end) return true;
  }
  return false;
}

/**
 * 构造输出侧残留查找函数。
 * @param {string[]} words 公开结构词表（严格哨兵另由 sentinel 正则覆盖）
 * @returns {(value: unknown, matchers: {exact: Set<string>, matcher: {match: Function}}, onHit: (hit: string) => void) => void}
 */
export function createPublicSpanScanner(words) {
  const matcher = buildMultiMatcher(
    words
      .filter((word) => typeof word === 'string' && word.length > 0)
      .map((text) => ({ text, boundary: /^[A-Za-z0-9]+$/.test(text) })),
  );
  return function forEachSensitiveHit(value, matchers, onHit) {
    const text = String(value ?? '');
    const trimmed = text.trim();
    let spans = null;
    const skipped = (start, end) => {
      if (start < 0 || end <= start) return false;
      if (!spans) spans = collectPublicSpans(text, matcher);
      return isCoveredByPublicSpan(spans, start, end);
    };
    if (matchers.exact.has(trimmed)) {
      const start = text.indexOf(trimmed);
      if (!skipped(start, start + trimmed.length)) onHit(trimmed);
    }
    matchers.matcher.match(text, (hit, start, end) => {
      if (!skipped(start, end)) onHit(hit);
    });
  };
}
