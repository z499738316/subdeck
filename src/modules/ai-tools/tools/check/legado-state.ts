/** Legado 书源视图：只声明四段流程读取的字段，值保持 unknown（读取前由规则函数归一）。 */
export type LegadoSourceView = {
  bookSourceUrl?: string;
  searchUrl?: unknown;
  ruleSearch?: Record<string, unknown> | null;
  ruleBookInfo?: Record<string, unknown> | null;
  ruleToc?: Record<string, unknown> | null;
  ruleContent?: Record<string, unknown> | null;
};

/** 目录章节视图：目录阶段产出的 name/url。 */
type LegadoChapterView = { name?: string; url?: string };

/** 书源/详情书籍视图：字段由既有规则输出或首条命中构造。 */
type LegadoBookView = {
  name?: string;
  author?: string;
  bookUrl?: string;
  coverUrl?: string;
  intro?: string;
};

/** 单阶段记录（search/detail/toc/content 共用键集）。 */
type LegadoStageEntry = {
  stage: string;
  ok: boolean;
  url: string;
  status: number;
  elapsed_ms: number;
  item_count: number;
  sample: unknown[];
  matched_selectors: string[];
  error: string;
};

/** 四段实测状态：只由 createLegadoState 构造，阶段函数按字段推进。 */
export type LegadoState = {
  source: LegadoSourceView;
  keyword: string;
  maxItems: number;
  stages: LegadoStageEntry[];
  matchedSelectors: string[];
  stageSelectors: {
    search: string[];
    detail: string[];
    toc: string[];
    content: string[];
  };
  started: number;
  searchOk: boolean;
  firstBook: LegadoBookView | null;
  detailOk: boolean;
  detailBook: LegadoBookView;
  tocUrl: string;
  tocOk: boolean;
  firstChapter: LegadoChapterView | null;
  unsupportedRule: string;
  earlyUnsupported: string;
};

/**
 * 书源规则字段：字符串原样 trim；数组按 base 递归 flatMap（运行期可能返回字符串数组，
 * 调用方一直按整体规则值使用）。类型按调用方口径声明为规则字符串，仅类型层收窄。
 */
export function legadoRuleFromList(value: string): string;
export function legadoRuleFromList(value: unknown): string;
export function legadoRuleFromList(value: unknown): string | string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => legadoRuleFromList(item));
  }
  return String(value ?? '').trim();
}

export function createLegadoState(
  source: LegadoSourceView,
  keyword: string,
  maxItems: number,
): LegadoState {
  return {
    source,
    keyword,
    maxItems,
    stages: [],
    matchedSelectors: [],
    stageSelectors: { search: [], detail: [], toc: [], content: [] },
    started: Date.now(),
    searchOk: false,
    firstBook: null,
    detailOk: false,
    detailBook: {},
    tocUrl: '',
    tocOk: false,
    firstChapter: null,
    unsupportedRule: '',
    earlyUnsupported: '',
  };
}

export function noteSelector(
  state: LegadoState,
  stage: 'search' | 'detail' | 'toc' | 'content',
  rule: string,
) {
  if (!rule) return;
  state.matchedSelectors.push(rule);
  state.stageSelectors[stage].push(rule);
}

export function unsupportedLegadoResult(state: LegadoState) {
  return {
    ok: true,
    verdict: 'unsupported',
    unsupported_rule: state.unsupportedRule || state.earlyUnsupported,
    stages: state.stages,
    matched_selectors: state.matchedSelectors,
    elapsed_ms: Date.now() - state.started,
    hint: '@js / XPath 规则不在 P0 支持范围。',
  };
}

export function buildLegadoResult(state: LegadoState) {
  const passed = state.stages.filter((stage) => stage.ok).length;
  const verdict = passed === state.stages.length ? 'pass' : state.searchOk ? 'partial' : 'fail';
  let hint: string;
  if (verdict === 'pass') {
    hint = '四个阶段均命中；规则仍可能受站点改版影响，建议定期复测。';
  } else if (verdict === 'partial') {
    hint = '搜索可用但后续阶段失败，不能视为完整可用书源。';
  } else {
    hint = '搜索阶段失败，书源可能失效或搜索规则不匹配。';
  }
  return {
    ok: true,
    verdict,
    book: state.detailBook?.name || '',
    stages: state.stages,
    matched_selectors: [...new Set(state.matchedSelectors)].slice(0, 30),
    elapsed_ms: Date.now() - state.started,
    hint,
  };
}
