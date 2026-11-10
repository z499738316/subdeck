export function legadoRuleFromList(value) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => legadoRuleFromList(item));
  }
  return String(value ?? '').trim();
}

export function createLegadoState(source, keyword, maxItems) {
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

export function noteSelector(state, stage, rule) {
  if (!rule) return;
  state.matchedSelectors.push(rule);
  state.stageSelectors[stage].push(rule);
}

export function unsupportedLegadoResult(state) {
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

export function buildLegadoResult(state) {
  const passed = state.stages.filter((stage) => stage.ok).length;
  const verdict = passed === state.stages.length ? 'pass' : state.searchOk ? 'partial' : 'fail';
  let hint;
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
