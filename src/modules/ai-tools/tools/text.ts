import { Parser, Tokenizer } from 'htmlparser2';
import { decode } from 'he';

/**
 * 小型文本工具：HTML 解码、正文提取与 CMS 特征识别。
 *
 * 标签/实体解析由 htmlparser2 + he 承担；本文件只保留正文提取与标题/CMS 的策略。
 * 解析器深嵌套呈非线性，按回调计数（深度/标签/属性/事件）超限时中止并改用
 * 线性 Tokenizer 回退，保证不可信 HTML 的时间与内存有界；正常文档仍走完整 Parser。
 */
export function clipText(value: unknown, max: number): string {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n…（内容已截断，共 ${text.length} 字符）`;
}

/** he.decode：完整 HTML5 命名实体表；非法数字码点回退 U+FFFD；&nbsp; 为 U+00A0。 */
export function decodeHtmlEntities(value: unknown): string {
  return decode(String(value ?? ''));
}

const SKIPPED_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
const BLOCK_CLOSE_RE = /^(?:p|div|li|tr|h[1-6]|section|article|table|ul|ol)$/;
// 与 htmlparser2@12.0.0 Parser.voidElements 一致：HTML 模式的 void 元素即使写成 `<br/>` 也立即闭合。
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'basefont',
  'br',
  'col',
  'command',
  'embed',
  'frame',
  'hr',
  'img',
  'input',
  'isindex',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
// Parser.emitOpenTag 会为这些集成点元素压入 None 上下文（例如 SVG 内的 foreignObject/title），
// 其内部重新按 HTML 规则处理自闭合；这里统一用小写匹配（foreignobject 由 Parser 在 SVG 内调整为 foreignObject）。
const HTML_INTEGRATION_TAGS = new Set([
  'mi',
  'mo',
  'mn',
  'ms',
  'mtext',
  'annotation-xml',
  'foreignobject',
  'desc',
  'title',
]);
// 与 htmlparser2@12.0.0 Parser.openImpliesClose 一致：打开这些标签时先隐式闭合栈顶同类元素。
const P_TAG = new Set(['p']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p']);
const FORM_TAGS = new Set([
  'input',
  'option',
  'optgroup',
  'select',
  'button',
  'datalist',
  'textarea',
]);
const TABLE_SECTION_TAGS = new Set(['thead', 'tbody']);
const DD_DT_TAGS = new Set(['dd', 'dt']);
const RT_RP_TAGS = new Set(['rt', 'rp']);
const OPEN_IMPLIES_CLOSE = new Map<string, Set<string>>([
  ['tr', new Set(['tr', 'th', 'td'])],
  ['th', new Set(['th'])],
  ['td', new Set(['thead', 'th', 'td'])],
  ['body', new Set(['head', 'link', 'script'])],
  ['a', new Set(['a'])],
  ['li', new Set(['li'])],
  ['p', P_TAG],
  ['h1', HEADING_TAGS],
  ['h2', HEADING_TAGS],
  ['h3', HEADING_TAGS],
  ['h4', HEADING_TAGS],
  ['h5', HEADING_TAGS],
  ['h6', HEADING_TAGS],
  ['select', FORM_TAGS],
  ['input', FORM_TAGS],
  ['output', FORM_TAGS],
  ['button', FORM_TAGS],
  ['datalist', FORM_TAGS],
  ['textarea', FORM_TAGS],
  ['option', new Set(['option'])],
  ['optgroup', new Set(['optgroup', 'option'])],
  ['dd', DD_DT_TAGS],
  ['dt', DD_DT_TAGS],
  ['address', P_TAG],
  ['article', P_TAG],
  ['aside', P_TAG],
  ['blockquote', P_TAG],
  ['details', P_TAG],
  ['div', P_TAG],
  ['dl', P_TAG],
  ['fieldset', P_TAG],
  ['figcaption', P_TAG],
  ['figure', P_TAG],
  ['footer', P_TAG],
  ['form', P_TAG],
  ['header', P_TAG],
  ['hr', P_TAG],
  ['main', P_TAG],
  ['nav', P_TAG],
  ['ol', P_TAG],
  ['pre', P_TAG],
  ['section', P_TAG],
  ['table', P_TAG],
  ['ul', P_TAG],
  ['rt', RT_RP_TAGS],
  ['rp', RT_RP_TAGS],
  ['tbody', TABLE_SECTION_TAGS],
  ['tfoot', TABLE_SECTION_TAGS],
]);

export const MAX_HTML_NESTING = 256;
export const MAX_HTML_TAGS = 400_000;
export const MAX_HTML_ATTRIBUTES = 200_000;
export const MAX_HTML_EVENTS = 1_000_000;

export class HtmlGuardError extends Error {
  declare name: string;
  constructor(message: string) {
    super(message);
    this.name = 'HtmlGuardError';
  }
}

type HtmlGuardState = { depth: number; tags: number; attrs: number; events: number };

/** 解析回调预算：嵌套深度、标签数、属性数与总事件数，任一超限立即中止 Parser。 */
export function createHtmlGuard() {
  const state: HtmlGuardState = { depth: 0, tags: 0, attrs: 0, events: 0 };
  const check = (): void => {
    if (
      state.depth > MAX_HTML_NESTING ||
      state.tags > MAX_HTML_TAGS ||
      state.attrs > MAX_HTML_ATTRIBUTES ||
      state.events > MAX_HTML_EVENTS
    ) {
      throw new HtmlGuardError('html-guard');
    }
  };
  return {
    open(): void {
      state.depth += 1;
      state.tags += 1;
      state.events += 1;
      check();
    },
    close(): void {
      state.events += 1;
      if (state.depth > 0) state.depth -= 1;
      check();
    },
    attr(): void {
      state.attrs += 1;
      state.events += 1;
      check();
    },
    event(): void {
      state.events += 1;
      check();
    },
  };
}

function normalizeExtractedText(text: string): string {
  return text
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type ExtractTextState = { parts: string[]; skipDepth: number };

function appendText(state: ExtractTextState, text: string): void {
  if (state.skipDepth === 0) state.parts.push(text);
}

function openTextTag(state: ExtractTextState, name: string): void {
  const tag = name.toLowerCase();
  if (SKIPPED_TEXT_TAGS.has(tag)) {
    if (state.skipDepth === 0) state.parts.push(' ');
    state.skipDepth += 1;
    return;
  }
  appendText(state, tag === 'br' ? '\n' : ' ');
}

function closeTextTag(state: ExtractTextState, name: string): void {
  const tag = name.toLowerCase();
  if (SKIPPED_TEXT_TAGS.has(tag)) {
    if (state.skipDepth > 0) state.skipDepth -= 1;
    else state.parts.push(' ');
    return;
  }
  if (state.skipDepth > 0) return;
  state.parts.push(BLOCK_CLOSE_RE.test(tag) ? '\n' : ' ');
}

/**
 * 流式事件提取正文：不构造 DOM，不递归遍历；跳过 script/style/noscript/template/svg
 * 与注释（含未闭合标签），解码实体后归一空白。输出始终是纯文本，不构成 HTML 渲染上下文。
 */
export function htmlToText(html: unknown): string {
  const source = String(html ?? '');
  const guard = createHtmlGuard();
  const state: ExtractTextState = { parts: [], skipDepth: 0 };
  const parser = new Parser(
    {
      onopentag(name) {
        guard.open();
        openTextTag(state, name);
      },
      onclosetag(name) {
        guard.close();
        closeTextTag(state, name);
      },
      ontext(text) {
        guard.event();
        appendText(state, text);
      },
      oncomment() {
        guard.event();
        appendText(state, ' ');
      },
      onprocessinginstruction() {
        guard.event();
        appendText(state, ' ');
      },
      onattribute() {
        guard.attr();
      },
    },
    { decodeEntities: false, recognizeSelfClosing: false },
  );
  try {
    parser.write(source);
    parser.end();
  } catch (err) {
    if (!(err instanceof HtmlGuardError)) throw err;
    return htmlToTextFallback(source);
  }
  return normalizeExtractedText(decodeHtmlEntities(state.parts.join('')));
}

type ForeignContextKind = 'none' | 'svg' | 'math';

/**
 * 线性 Tokenizer 回退状态。为复现 Parser 主路径的自闭合/foreign 语义，
 * 用 Map+前驱索引维护开放元素栈（无 lastIndexOf，均摊 O(1) 且有界）；
 * 栈项同时记录是否压入 Parser 的 foreignContext（svg/math/HTML 集成点）。
 */
type TextTokenizerState = ExtractTextState & {
  source: string;
  pendingTag: string;
  foreignContext: ForeignContextKind[];
  openTags: string[];
  prevSameTag: number[];
  lastOpenIndex: Map<string, number>;
  pushedContext: boolean[];
};

function isInForeignContext(scan: TextTokenizerState): boolean {
  return scan.foreignContext[scan.foreignContext.length - 1] !== 'none';
}

/** 与 Parser.readTagName 一致：HTML 上下文的 <image> 归一为 void 元素 img。 */
function normalizeTokenTag(scan: TextTokenizerState, tag: string): string {
  return !isInForeignContext(scan) && tag === 'image' ? 'img' : tag;
}

function pushOpenTag(scan: TextTokenizerState, tag: string): void {
  const index = scan.openTags.length;
  const previous = scan.lastOpenIndex.get(tag);
  scan.openTags.push(tag);
  scan.prevSameTag.push(previous === undefined ? -1 : previous);
  scan.lastOpenIndex.set(tag, index);
  let context: ForeignContextKind | null = null;
  if (tag === 'svg') context = 'svg';
  else if (tag === 'math') context = 'math';
  else if (HTML_INTEGRATION_TAGS.has(tag)) context = 'none';
  scan.pushedContext.push(context !== null);
  if (context) scan.foreignContext.push(context);
}

function popOpenTag(scan: TextTokenizerState): void {
  const tag = scan.openTags.pop();
  if (tag === undefined) return;
  const previous = scan.prevSameTag.pop();
  if (previous !== undefined && previous >= 0) scan.lastOpenIndex.set(tag, previous);
  else scan.lastOpenIndex.delete(tag);
  if (scan.pushedContext.pop()) scan.foreignContext.pop();
  closeTextTag(scan, tag);
}

/**
 * 打开标签：与 Parser emitOpenTag/endOpenTag 对齐（void 立即开闭不压栈；
 * 自闭合仅在 foreign 上下文立即闭合，普通 HTML 标签按开始标签处理）。
 */
function scanOpenTag(scan: TextTokenizerState, selfClosing: boolean): void {
  const tag = normalizeTokenTag(scan, scan.pendingTag);
  scan.pendingTag = '';
  const implied = OPEN_IMPLIES_CLOSE.get(tag);
  if (implied) {
    while (scan.openTags.length > 0 && implied.has(scan.openTags[scan.openTags.length - 1])) {
      popOpenTag(scan);
    }
  }
  const isVoid = VOID_ELEMENTS.has(tag);
  if (!isVoid) pushOpenTag(scan, tag);
  openTextTag(scan, tag);
  if (isVoid) closeTextTag(scan, tag);
  else if (selfClosing && isInForeignContext(scan)) popOpenTag(scan);
}

function scanTextClose(scan: TextTokenizerState, rawTag: string): void {
  const tag = normalizeTokenTag(scan, rawTag);
  if (VOID_ELEMENTS.has(tag)) {
    if (tag === 'br') {
      openTextTag(scan, tag);
      closeTextTag(scan, tag);
    }
    return;
  }
  const index = scan.lastOpenIndex.get(tag);
  if (index !== undefined) {
    while (scan.openTags.length > index) popOpenTag(scan);
    return;
  }
  if (tag === 'p') {
    openTextTag(scan, tag);
    closeTextTag(scan, tag);
  }
}

function createTextTokenizer(scan: TextTokenizerState): Tokenizer {
  const source = scan.source;
  return new Tokenizer(
    { decodeEntities: false, recognizeSelfClosing: false },
    {
      onopentagname(start, end) {
        scan.pendingTag = source.slice(start, end).toLowerCase();
      },
      onopentagend() {
        scanOpenTag(scan, false);
      },
      onselfclosingtag() {
        scanOpenTag(scan, true);
      },
      onclosetag(start, end) {
        scanTextClose(scan, source.slice(start, end).toLowerCase());
      },
      ontext(start, end) {
        appendText(scan, source.slice(start, end));
      },
      ontextentity(codepoint) {
        appendText(scan, String.fromCodePoint(codepoint));
      },
      oncomment() {
        appendText(scan, ' ');
      },
      onprocessinginstruction() {
        appendText(scan, ' ');
      },
      ondeclaration() {
        appendText(scan, ' ');
      },
      oncdata(start, end, offset) {
        if (isInForeignContext(scan)) appendText(scan, source.slice(start, end - offset));
        else appendText(scan, ' ');
      },
      onattribdata() {},
      onattribentity() {},
      onattribend() {},
      onattribname() {},
      onend() {},
      isInForeignContext() {
        return isInForeignContext(scan);
      },
    },
  );
}

/** 线性 Tokenizer 回退：元素栈为 O(1) 均摊更新，避免深嵌套下 Parser 栈的二次复杂度。 */
function htmlToTextFallback(source: string): string {
  const scan: TextTokenizerState = {
    source,
    parts: [],
    skipDepth: 0,
    pendingTag: '',
    foreignContext: ['none'],
    openTags: [],
    prevSameTag: [],
    lastOpenIndex: new Map(),
    pushedContext: [],
  };
  const tokenizer = createTextTokenizer(scan);
  tokenizer.write(source);
  tokenizer.end();
  return normalizeExtractedText(decodeHtmlEntities(scan.parts.join('')));
}

interface TitleState {
  titleSeen: boolean;
  inTitle: boolean;
  titleParts: string[];
  ogContent: string | null;
}

function handleTitleOpen(state: TitleState, tag: string, attrs: Record<string, string>) {
  if (tag === 'title' && !state.titleSeen) {
    state.titleSeen = true;
    state.inTitle = true;
    return;
  }
  if (tag !== 'meta' || state.ogContent !== null) return;
  const property = String(attrs.property ?? '').toLowerCase();
  const content = attrs.content;
  if (property === 'og:site_name' && typeof content === 'string' && content !== '') {
    state.ogContent = content;
  }
}

function finalizeTitle(state: TitleState): string {
  const rawTitle = state.titleParts.join('');
  if (rawTitle) {
    const title = decodeHtmlEntities(htmlToText(rawTitle)).replace(/\s+/g, ' ').trim();
    if (title) return title.slice(0, 200);
  }
  return state.ogContent === null ? '' : decodeHtmlEntities(state.ogContent).slice(0, 200);
}

type TitleTokenizerState = {
  title: TitleState;
  source: string;
  tag: string;
  attrs: Record<string, string>;
  attrName: string;
  attrValue: string;
};

function openTitleToken(scan: TitleTokenizerState): void {
  handleTitleOpen(scan.title, scan.tag, scan.attrs);
  scan.tag = '';
  scan.attrs = {};
}

function createTitleTokenizer(scan: TitleTokenizerState): Tokenizer {
  const source = scan.source;
  // 与 extractTitle 的 Parser 主路径一致：HTML 模式不识别自闭合；`<meta .../>`/`<title/>`
  // 仍通过 onselfclosingtag 作为开始标签处理（非 void title 继续进入 RCDATA 直到闭合/EOF）。
  return new Tokenizer(
    { decodeEntities: false, recognizeSelfClosing: false },
    {
      onopentagname(start, end) {
        scan.tag = source.slice(start, end).toLowerCase();
        scan.attrs = {};
      },
      onattribname(start, end) {
        scan.attrName = source.slice(start, end).toLowerCase();
        scan.attrValue = '';
      },
      onattribdata(start, end) {
        scan.attrValue += source.slice(start, end);
      },
      onattribentity(codepoint) {
        scan.attrValue += String.fromCodePoint(codepoint);
      },
      onattribend() {
        if (scan.attrName === 'property' || scan.attrName === 'content') {
          scan.attrs[scan.attrName] = scan.attrValue;
        }
        scan.attrName = '';
        scan.attrValue = '';
      },
      onopentagend() {
        openTitleToken(scan);
      },
      onselfclosingtag() {
        openTitleToken(scan);
      },
      onclosetag(start, end) {
        const tag = source.slice(start, end).toLowerCase();
        if (scan.title.inTitle && tag === 'title') scan.title.inTitle = false;
      },
      ontext(start, end) {
        if (scan.title.inTitle) scan.title.titleParts.push(source.slice(start, end));
      },
      ontextentity() {},
      oncomment() {},
      ondeclaration() {},
      onprocessinginstruction() {},
      oncdata() {},
      onend() {},
    },
  );
}

function extractTitleFallback(source: string): string {
  const title: TitleState = { titleSeen: false, inTitle: false, titleParts: [], ogContent: null };
  const scan: TitleTokenizerState = {
    title,
    source,
    tag: '',
    attrs: {},
    attrName: '',
    attrValue: '',
  };
  const tokenizer = createTitleTokenizer(scan);
  tokenizer.write(source);
  tokenizer.end();
  return finalizeTitle(title);
}

/**
 * 标题提取：<title> 原文经 htmlToText 后在旧实现上保留二次实体解码口径；
 * 缺失/为空时回退 <meta property="og:site_name" content="...">（属性顺序与引号由解析器处理）。
 */
export function extractTitle(html: unknown): string {
  const source = String(html ?? '');
  const guard = createHtmlGuard();
  const state: TitleState = { titleSeen: false, inTitle: false, titleParts: [], ogContent: null };
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        guard.open();
        handleTitleOpen(state, name.toLowerCase(), attrs);
      },
      onattribute() {
        guard.attr();
      },
      ontext(text) {
        guard.event();
        if (state.inTitle) state.titleParts.push(text);
      },
      onclosetag(name) {
        guard.close();
        if (state.inTitle && name.toLowerCase() === 'title') state.inTitle = false;
      },
    },
    { decodeEntities: false, recognizeSelfClosing: false },
  );
  try {
    parser.write(source);
    parser.end();
  } catch (err) {
    if (!(err instanceof HtmlGuardError)) throw err;
    return extractTitleFallback(source);
  }
  return finalizeTitle(state);
}

export function detectCms(html: unknown): string[] {
  const source = String(html ?? '');
  const hits: string[] = [];
  const signatures: Array<[string, RegExp]> = [
    ['苹果CMS / maccms', /maccms|mac_cms|苹果cms|苹果 CMS/i],
    ['苹果CMS V10 采集接口', /provide\/vod|api\.php\/provide/i],
    ['海洋CMS / seacms', /seacms|海洋cms|海洋 CMS/i],
    ['DedeCMS', /dedecms|dede\//i],
    ['WordPress', /wp-content|wordpress/i],
    ['Discuz', /discuz/i],
  ];
  for (const [name, re] of signatures) {
    if (re.test(source)) hits.push(name);
  }
  return hits;
}
