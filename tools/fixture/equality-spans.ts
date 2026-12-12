// 等值检查输出侧的公开跨度跳过：命中区间完整落在严格哨兵/公开 MIME/模型名/
// UA/枚举/路由/scheme 内才跳过，跨边界仍算残留。R9 拆出独立模块控制主文件规模。
import { buildMultiMatcher } from './multi-match.mjs';
import { STRICT_SENTINEL_SPAN_PATTERNS } from './sentinel.mjs';

interface Span {
  start: number;
  end: number;
}

interface MultiMatcher {
  match(text: string, onMatch: (word: string, start: number, end: number) => void): void;
}

interface PublicMatchers {
  exact: Set<string>;
  matcher: MultiMatcher;
}

function collectPublicSpans(text: string, matcher: MultiMatcher): Span[] {
  const spans: Span[] = [];
  for (const pattern of STRICT_SENTINEL_SPAN_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      spans.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  // 公开词表统一小写；只有 lower 后长度不变时才用位置映射（ASCII 安全）。
  const lower = text.toLowerCase();
  if (lower.length === text.length) {
    matcher.match(lower, (word: string, start: number, end: number) => spans.push({ start, end }));
  }
  return spans;
}

function isCoveredByPublicSpan(spans: Span[], start: number, end: number): boolean {
  for (const span of spans) {
    if (span.start <= start && span.end >= end) return true;
  }
  return false;
}

/** 构造输出侧残留查找函数；严格哨兵另由 sentinel 正则覆盖。 */
export function createPublicSpanScanner(
  words: string[],
): (value: unknown, matchers: PublicMatchers, onHit: (hit: string) => void) => void {
  const matcher: MultiMatcher = buildMultiMatcher(
    words
      .filter((word) => typeof word === 'string' && word.length > 0)
      .map((text) => ({ text, boundary: /^[A-Za-z0-9]+$/.test(text) })),
  );
  return function forEachSensitiveHit(
    value: unknown,
    matchers: PublicMatchers,
    onHit: (hit: string) => void,
  ) {
    const text = String(value ?? '');
    const trimmed = text.trim();
    let spans: Span[] | null = null;
    const skipped = (start: number, end: number) => {
      if (start < 0 || end <= start) return false;
      if (!spans) spans = collectPublicSpans(text, matcher);
      return isCoveredByPublicSpan(spans, start, end);
    };
    if (matchers.exact.has(trimmed)) {
      const start = text.indexOf(trimmed);
      if (!skipped(start, start + trimmed.length)) onHit(trimmed);
    }
    matchers.matcher.match(text, (hit: string, start: number, end: number) => {
      if (!skipped(start, end)) onHit(hit);
    });
  };
}
