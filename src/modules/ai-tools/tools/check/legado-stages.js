import { resolveToolIo } from '../../io.js';
import { redactSecrets } from '../fetch.js';
import { LegadoUnsupportedRule, runLegadoRule } from '../html.js';
import { fetchStageText } from './tvbox-site.js';
import { legadoRuleFromList, noteSelector } from './legado-state.js';

function parseDetailBook(state, text, firstBook) {
  const info = state.source.ruleBookInfo || {};
  const pick = (name) => {
    const rule = legadoRuleFromList(info[name]);
    if (!rule) return '';
    try {
      const result = runLegadoRule(text, rule, {
        baseUrl: firstBook.bookUrl,
        page: 1,
      });
      if (result.values.length) noteSelector(state, 'detail', rule);
      return String(result.values[0] ?? '').trim();
    } catch (err) {
      if (err instanceof LegadoUnsupportedRule) throw err;
      return '';
    }
  };
  const detailBook = {
    ...firstBook,
    name: pick('name') || firstBook.name,
    author: pick('author') || firstBook.author,
    intro: pick('intro'),
  };
  const tocUrl = pick('tocUrl') || firstBook.bookUrl;
  const detailOk = Boolean(detailBook.name);
  return {
    detailBook,
    tocUrl,
    detailOk,
    detailError: detailOk ? '' : '详情规则没有命中书名',
  };
}

export async function runDetailStage(state, io = resolveToolIo()) {
  state.detailBook = state.firstBook || {};
  if (!(state.searchOk && state.firstBook?.bookUrl)) {
    state.stages.push({
      stage: 'detail',
      ok: false,
      url: '',
      status: 0,
      elapsed_ms: 0,
      item_count: 0,
      sample: [],
      matched_selectors: [],
      error: state.searchOk ? '搜索没有返回书籍详情地址' : '搜索未通过，跳过详情',
    });
    return;
  }
  const firstBook = state.firstBook;
  const detailStarted = Date.now();
  const detailFetch = await fetchStageText(firstBook.bookUrl, { io });
  let detailOk = false;
  let detailError;
  let tocUrl = '';
  if (!detailFetch.ok) {
    detailError = detailFetch.error;
  } else if (detailFetch.status >= 400) {
    detailError = `HTTP ${detailFetch.status}`;
  } else {
    const parsed = parseDetailBook(state, detailFetch.text, firstBook);
    state.detailBook = parsed.detailBook;
    tocUrl = parsed.tocUrl;
    detailOk = parsed.detailOk;
    detailError = parsed.detailError;
  }
  state.detailOk = detailOk;
  state.tocUrl = tocUrl;
  state.stages.push({
    stage: 'detail',
    ok: detailOk,
    url: redactSecrets(firstBook.bookUrl),
    status: detailFetch.status || 0,
    elapsed_ms: Date.now() - detailStarted,
    item_count: detailOk ? 1 : 0,
    sample: [state.detailBook.name].filter(Boolean),
    matched_selectors: [...new Set(state.stageSelectors.detail)],
    error: detailError,
  });
}

function runTocRules(state, text, tocUrl) {
  const source = state.source;
  const listRule = legadoRuleFromList(source.ruleToc?.chapterList);
  if (!listRule) throw new Error('缺少 ruleToc.chapterList');
  const listResult = runLegadoRule(text, listRule, {
    baseUrl: tocUrl,
    page: 1,
  });
  if (!listResult.values.length) {
    return { tocOk: false, tocSample: [], firstChapter: null, itemCount: 0 };
  }
  noteSelector(state, 'toc', listRule);
  const first = listResult.values[0];
  const pickName = legadoRuleFromList(source.ruleToc?.chapterName);
  const pickUrl = legadoRuleFromList(source.ruleToc?.chapterUrl);
  const run = (rule, item = first) => {
    if (!rule) return '';
    try {
      const result = runLegadoRule(typeof item === 'object' ? item : text, rule, {
        baseUrl: tocUrl,
        page: 1,
      });
      if (result.values.length) noteSelector(state, 'toc', rule);
      return String(result.values[0] ?? '').trim();
    } catch (err) {
      if (err instanceof LegadoUnsupportedRule) throw err;
      return '';
    }
  };
  const firstChapter = {
    name:
      run(pickName) ||
      (typeof first === 'object' ? String(first.name || first.chapterName || '') : ''),
    url:
      run(pickUrl) ||
      (typeof first === 'object' ? String(first.url || first.chapterUrl || '') : ''),
  };
  const tocSample = listResult.values
    .slice(0, state.maxItems)
    .map((item) => {
      const name = typeof item === 'object' && item !== null ? run(pickName, item) : '';
      if (name) return name;
      if (typeof item === 'object' && item !== null) {
        return String(item.name || item.chapterName || '');
      }
      return String(item || '').trim();
    })
    .filter(Boolean);
  return {
    tocOk: Boolean(firstChapter.url),
    tocSample,
    firstChapter,
    itemCount: listResult.values.length,
  };
}

export async function runTocStage(state, io = resolveToolIo()) {
  if (!(state.detailOk && state.tocUrl)) {
    state.stages.push({
      stage: 'toc',
      ok: false,
      url: '',
      status: 0,
      elapsed_ms: 0,
      item_count: 0,
      sample: [],
      matched_selectors: [],
      error: state.detailOk ? '没有目录地址' : '详情未通过，跳过目录',
    });
    return;
  }
  const tocUrl = state.tocUrl;
  const tocStarted = Date.now();
  const tocFetch = await fetchStageText(tocUrl, { io });
  let tocOk = false;
  let tocError = '';
  let tocSample = [];
  let firstChapter = null;
  let itemCount = 0;
  if (!tocFetch.ok) {
    tocError = tocFetch.error;
  } else if (tocFetch.status >= 400) {
    tocError = `HTTP ${tocFetch.status}`;
  } else {
    try {
      const result = runTocRules(state, tocFetch.text, tocUrl);
      tocOk = result.tocOk;
      tocSample = result.tocSample;
      firstChapter = result.firstChapter;
      itemCount = result.itemCount;
      if (!tocOk) tocError = '目录规则没有命中章节';
    } catch (err) {
      if (err instanceof LegadoUnsupportedRule) {
        state.earlyUnsupported = err.rule;
        return;
      }
      tocError = err?.message || '目录规则执行失败';
    }
  }
  state.tocOk = tocOk;
  state.firstChapter = firstChapter;
  state.stages.push({
    stage: 'toc',
    ok: tocOk,
    url: redactSecrets(tocUrl),
    status: tocFetch.status || 0,
    elapsed_ms: Date.now() - tocStarted,
    item_count: tocOk ? Math.min(itemCount, state.maxItems) : 0,
    sample: tocSample.length ? tocSample : [firstChapter?.name].filter(Boolean),
    matched_selectors: [...new Set(state.stageSelectors.toc)],
    error: tocError,
  });
}

function runContentRules(state, text, contentUrl) {
  const rule = legadoRuleFromList(state.source.ruleContent?.content);
  if (!rule) throw new Error('缺少 ruleContent.content');
  const result = runLegadoRule(text, rule, {
    baseUrl: contentUrl,
    page: 1,
  });
  if (!result.values.length) return { contentOk: false, contentSample: '' };
  noteSelector(state, 'content', rule);
  const contentSample = String(result.values[0] || '')
    .trim()
    .slice(0, 200);
  return { contentOk: contentSample.length > 0, contentSample };
}

export async function runContentStage(state, io = resolveToolIo()) {
  if (!(state.tocOk && state.firstChapter?.url)) {
    state.stages.push({
      stage: 'content',
      ok: false,
      url: '',
      status: 0,
      elapsed_ms: 0,
      item_count: 0,
      sample: [],
      matched_selectors: [],
      error: state.tocOk ? '目录没有返回章节地址' : '目录未通过，跳过正文',
    });
    return;
  }
  const contentUrl = state.firstChapter.url;
  const contentStarted = Date.now();
  const contentFetch = await fetchStageText(contentUrl, { io });
  let contentOk = false;
  let contentError = '';
  let contentSample = '';
  if (!contentFetch.ok) {
    contentError = contentFetch.error;
  } else if (contentFetch.status >= 400) {
    contentError = `HTTP ${contentFetch.status}`;
  } else {
    try {
      const result = runContentRules(state, contentFetch.text, contentUrl);
      contentOk = result.contentOk;
      contentSample = result.contentSample;
      if (!contentOk) contentError = '正文规则没有命中内容';
    } catch (err) {
      if (err instanceof LegadoUnsupportedRule) {
        state.earlyUnsupported = err.rule;
        return;
      }
      contentError = err?.message || '正文规则执行失败';
    }
  }
  state.stages.push({
    stage: 'content',
    ok: contentOk,
    url: redactSecrets(contentUrl),
    status: contentFetch.status || 0,
    elapsed_ms: Date.now() - contentStarted,
    item_count: contentOk ? 1 : 0,
    sample: contentSample ? [contentSample] : [],
    matched_selectors: [...new Set(state.stageSelectors.content)],
    error: contentError,
  });
}
