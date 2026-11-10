import { resolveToolIo } from '../../io.js';
import { redactSecrets } from '../fetch.js';
import { LegadoUnsupportedRule, resolveLegadoVars, runLegadoRule } from '../html.js';
import { fetchStageText } from './tvbox-site.js';
import { legadoRuleFromList, noteSelector } from './legado-state.js';

function runSearchRules(state, text) {
  const source = state.source;
  const keyword = state.keyword;
  const bookListRule = legadoRuleFromList(source.ruleSearch?.bookList);
  if (!bookListRule) throw new Error('缺少 ruleSearch.bookList');
  const listResult = runLegadoRule(text, bookListRule, {
    key: encodeURIComponent(keyword),
    page: 1,
    baseUrl: source.bookSourceUrl || '',
  });
  noteSelector(state, 'search', bookListRule);
  const itemCount = listResult.values.length;
  if (!itemCount) return { searchOk: false, firstBook: null, itemCount };
  let searchOk = true;
  const first = listResult.values[0];
  const fields = source.ruleSearch || {};
  const pick = (name) => {
    const rule = legadoRuleFromList(fields[name]);
    if (!rule) return '';
    try {
      const result = runLegadoRule(typeof first === 'object' ? first : text, rule, {
        key: encodeURIComponent(keyword),
        page: 1,
        baseUrl: source.bookSourceUrl || '',
      });
      if (result.values.length) noteSelector(state, 'search', rule);
      return String(result.values[0] ?? '').trim();
    } catch (err) {
      if (err instanceof LegadoUnsupportedRule) throw err;
      return '';
    }
  };
  if (typeof first === 'object' && first !== null) {
    searchOk = Boolean(first.name || first.bookName || first.bookUrl);
  }
  const firstBook = {
    name:
      pick('name') || (typeof first === 'object' ? String(first.name || first.bookName || '') : ''),
    author: pick('author'),
    bookUrl: pick('bookUrl') || (typeof first === 'object' ? String(first.bookUrl || '') : ''),
    coverUrl: pick('coverUrl'),
  };
  return { searchOk, firstBook, itemCount };
}

export async function runSearchStage(state, searchUrlTemplate, io = resolveToolIo()) {
  const source = state.source;
  const searchUrl = resolveLegadoVars(searchUrlTemplate, {
    key: encodeURIComponent(state.keyword),
    page: 1,
    baseUrl: source.bookSourceUrl || '',
  });
  const searchStarted = Date.now();
  const searchFetch = await fetchStageText(searchUrl, { io });
  let searchOk = false;
  let searchError = '';
  let firstBook = null;
  let itemCount = 0;
  if (!searchFetch.ok) {
    searchError = searchFetch.error;
  } else if (searchFetch.status >= 400) {
    searchError = `HTTP ${searchFetch.status}`;
  } else {
    try {
      const result = runSearchRules(state, searchFetch.text);
      searchOk = result.searchOk;
      firstBook = result.firstBook;
      itemCount = result.itemCount;
      if (!searchOk) searchError = '搜索规则没有命中条目';
    } catch (err) {
      if (err instanceof LegadoUnsupportedRule) {
        state.unsupportedRule = err.rule;
        searchError = '规则包含 @js 等不支持的能力';
      } else {
        searchError = err?.message || '搜索规则执行失败';
      }
    }
  }
  state.searchOk = searchOk;
  state.firstBook = firstBook;
  state.stages.push({
    stage: 'search',
    ok: searchOk,
    url: redactSecrets(searchUrl),
    status: searchFetch.status || 0,
    elapsed_ms: Date.now() - searchStarted,
    item_count: searchOk ? Math.min(itemCount, state.maxItems) : 0,
    sample: firstBook ? [firstBook.name].filter(Boolean) : [],
    matched_selectors: [...new Set(state.stageSelectors.search)],
    error: searchError,
  });
}
