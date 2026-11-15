/*
 * ui:check 浏览器端检测函数：由 Playwright 序列化后在页面里执行，函数体内不能引用模块作用域。
 * 公共工具先经 installHelpers() 挂到 window.__uc*，三类扫描函数通过 window 调用。
 * 口径（容差 1px）见任务 01 AC-01：overflow / touch（仅 390 宽）/ vertical；
 * overlap（仅 390 宽，S2-d）：相邻可点控件命中区矩形相交。
 */

export type ViolationType = 'overflow' | 'touch' | 'vertical' | 'overlap';

export interface Exemption {
  selector: string;
  type: ViolationType;
  reason: string;
}

export interface RawHit {
  type: ViolationType;
  selector: string;
  size: string;
  /** 命中豁免时为豁免条目的 selector。 */
  exemptedBy?: string;
  /** 非默认交互状态下扫出的违规，记状态名（如“数据表展开”）。 */
  state?: string;
}

type HelperWindow = Window & {
  __ucPath(el: Element): string;
  __ucSize(value: number): number;
  __ucVisible(el: Element): boolean;
  __ucHit(el: Element, type: ViolationType, size: string, exemptions: Exemption[]): RawHit;
  __ucTouchable(el: HTMLElement): boolean;
  __ucHittable(el: HTMLElement): boolean;
  __ucClipRect(el: Element, stop: Element | null): Box;
  __ucPairOverlap(a: HTMLElement, b: HTMLElement, rowNeighbor: number): string;
};

/** 可定位选择器：向上最多 4 级，遇到 data-testid / id 即停；附 role 与 aria-label 便于定位。 */
function elementPath(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && parts.length < 4 && node !== document.body) {
    const tag = node.tagName.toLowerCase();
    const testId = node.getAttribute('data-testid');
    if (testId) {
      parts.unshift(`${tag}[data-testid="${testId}"]`);
      break;
    }
    if (node.id) {
      parts.unshift(`${tag}#${node.id}`);
      break;
    }
    const classes = Array.from(node.classList).filter((name) => /^[a-z][\w-]*$/i.test(name));
    let segment =
      tag +
      classes
        .slice(0, 2)
        .map((name) => `.${name}`)
        .join('');
    const role = node.getAttribute('role');
    const label = node.getAttribute('aria-label');
    if (role) segment += `[role="${role}"]`;
    if (label) segment += `[aria-label="${label.slice(0, 24)}"]`;
    parts.unshift(segment);
    node = node.parentElement;
  }
  return parts.join(' > ') || el.tagName.toLowerCase();
}

/** 可见：非零尺寸（>1px，排除 sr-only 1×1）、visibility 可见、不在 aria-hidden/inert 子树。 */
function isVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return false;
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  return !el.closest('[aria-hidden="true"], [inert]');
}

function makeHit(el: Element, type: ViolationType, size: string, exemptions: Exemption[]): RawHit {
  const w = window as unknown as HelperWindow;
  const hit: RawHit = { type, selector: w.__ucPath(el), size };
  const rule = exemptions.find((item) => item.type === type && el.matches(item.selector));
  if (rule) hit.exemptedBy = rule.selector;
  return hit;
}

/**
 * 能接收点击的候选：可见、pointer-events 不为 none、不是视觉隐藏的原生 input、
 * 不是正文段落内的行内文字链接。禁用控件仍会吃掉点击（死区），这里不排除，由调用方决定。
 */
function isHittable(el: HTMLElement): boolean {
  const w = window as unknown as HelperWindow;
  if (!w.__ucVisible(el)) return false;
  const style = getComputedStyle(el);
  if (style.pointerEvents === 'none') return false;
  if (el instanceof HTMLInputElement) {
    const clipped = style.clipPath.startsWith('inset') || style.clip.startsWith('rect');
    if (Number(style.opacity) === 0 || clipped) return false;
  }
  if (el.tagName === 'A') {
    // 正文段落内的文字链接：位于 <p> 内（flex 段落会把 inline 子项 blockify，不看 display），
    // 或 display 为 inline* 且父元素直接含有非空文本节点（链接嵌在一句话里）。
    if (el.closest('p')) return false;
    const siblings = Array.from(el.parentElement?.childNodes || []);
    const inText = siblings.some(
      (node) => node !== el && node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    if (inText && style.display.startsWith('inline')) return false;
  }
  return true;
}

/** 触控候选过滤：在 isHittable 基础上再排除禁用控件。 */
function isTouchable(el: HTMLElement): boolean {
  const w = window as unknown as HelperWindow;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  return w.__ucHittable(el);
}

/** 注入公共工具；每次导航后需重新注入。 */
export function helperSource(): string {
  return [
    `window.__ucPath = ${elementPath.toString()};`,
    `window.__ucSize = (value) => Math.round(value * 10) / 10;`,
    `window.__ucVisible = ${isVisible.toString()};`,
    `window.__ucHit = ${makeHit.toString()};`,
    `window.__ucHittable = ${isHittable.toString()};`,
    `window.__ucTouchable = ${isTouchable.toString()};`,
    `window.__ucClipRect = ${clipRect.toString()};`,
    `window.__ucPairOverlap = ${pairOverlap.toString()};`,
  ].join('\n');
}

export const OVERFLOW_CONTAINERS = [
  'main',
  'article',
  'section',
  'aside',
  '[role="dialog"]',
  '[role="region"]',
  '[class*="shadow-panel"]',
  '[class*="rounded-lg"][class*="border"]',
  // 不含 [data-testid^="page-"] 页面根：SceneHeader 用负 margin 出血到 gutter（设计意图），
  // 会让页面根 scrollWidth 恒多出一个 gutter；页面根之外的真实溢出由 main 与 documentElement 覆盖。
  '[data-testid^="card-"]',
  '[data-testid*="-card"]',
].join(', ');

/** 横向溢出：页面级 + 卡片/面板容器级；overflow-x:auto|scroll 的有意横滚容器不算自身溢出。 */
export function scanOverflow(args: { exemptions: Exemption[]; containers: string }): RawHit[] {
  const w = window as unknown as HelperWindow;
  const hits: RawHit[] = [];
  const root = document.documentElement;
  const viewport = root.clientWidth;
  if (root.scrollWidth > root.clientWidth + 1) {
    const size = `scrollWidth ${root.scrollWidth}>${root.clientWidth}`;
    hits.push(w.__ucHit(root, 'overflow', size, args.exemptions));
  }
  const scrolls = (el: Element) => /auto|scroll/.test(getComputedStyle(el).overflowX);
  const insideScroller = (el: Element) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (scrolls(node)) return true;
    }
    return false;
  };
  for (const el of Array.from(document.querySelectorAll(args.containers))) {
    if (!w.__ucVisible(el) || el.clientWidth === 0) continue;
    const rect = el.getBoundingClientRect();
    let size = '';
    if (!scrolls(el) && el.scrollWidth > el.clientWidth + 1) {
      size = `scrollWidth ${el.scrollWidth}>${el.clientWidth}`;
    } else if (rect.right > viewport + 1 && !insideScroller(el)) {
      size = `right ${w.__ucSize(rect.right)}>${viewport} (width ${w.__ucSize(rect.width)})`;
    }
    if (size) hits.push(w.__ucHit(el, 'overflow', size, args.exemptions));
  }
  return hits;
}

export const TOUCH_TARGETS = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="menuitem"]',
  'select',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'summary',
].join(', ');

/** 触控目标（只在 390 宽调用）：宽或高 < 40 判违规；被关联 label 包住的控件按两者外包矩形计。 */
export function scanTouch(args: { exemptions: Exemption[]; targets: string }): RawHit[] {
  const w = window as unknown as HelperWindow;
  const hits: RawHit[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(args.targets))) {
    if (!w.__ucTouchable(el)) continue;
    // 被 <label> 包住的控件：点 label 即点控件，命中区取两者外包矩形（如事件复选框行 min-h-10）。
    const label = el.closest('label');
    const own = el.getBoundingClientRect();
    const outer = label?.control === el ? label.getBoundingClientRect() : own;
    const rect = {
      width: Math.max(own.right, outer.right) - Math.min(own.left, outer.left),
      height: Math.max(own.bottom, outer.bottom) - Math.min(own.top, outer.top),
    };
    if (rect.width >= 40 && rect.height >= 40) continue;
    const size = `${w.__ucSize(rect.width)}×${w.__ucSize(rect.height)}`;
    hits.push(w.__ucHit(el, 'touch', size, args.exemptions));
  }
  return hits;
}

export const HEADING_TARGETS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  '[role="heading"]',
  '[data-slot="card-title"]',
  '[data-slot="badge"]',
  // Badge / TypeBadge 共同的外观类组合（web/src/components/ui/badge.tsx、common/type-badge.tsx）。
  'span[class*="rounded-xs"][class*="border"][class*="px-1.5"]',
].join(', ');

/** 文字竖排：文本 ≥2 字符，高度 > 3×行高（normal 按 1.2×字号）且宽度 < 2×字号。 */
export function scanVertical(args: { exemptions: Exemption[]; targets: string }): RawHit[] {
  const w = window as unknown as HelperWindow;
  const hits: RawHit[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(args.targets))) {
    if (!w.__ucVisible(el)) continue;
    if (Array.from((el.innerText || '').trim()).length < 2) continue;
    const style = getComputedStyle(el);
    const fontSize = Number.parseFloat(style.fontSize);
    const lineHeight =
      style.lineHeight === 'normal' ? 1.2 * fontSize : Number.parseFloat(style.lineHeight);
    const rect = el.getBoundingClientRect();
    if (!(rect.height > 3 * lineHeight && rect.width < 2 * fontSize)) continue;
    const size = `${w.__ucSize(rect.width)}×${w.__ucSize(rect.height)} (font ${fontSize}px, line ${w.__ucSize(lineHeight)}px)`;
    hits.push(w.__ucHit(el, 'vertical', size, args.exemptions));
  }
  return hits;
}

/** 命中区重叠候选：触控目标 + 关联了控件的 <label>（点 label 等于点它的控件）。 */
export const OVERLAP_TARGETS = `${TOUCH_TARGETS}, label`;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 命中区矩形：getBoundingClientRect 再被 el 与 stop 之间（不含 stop）的 overflow 祖先裁剪。 */
function clipRect(el: Element, stop: Element | null): Box {
  const box = el.getBoundingClientRect();
  let { left, right, top, bottom } = box;
  for (let node = el.parentElement; node && node !== stop; node = node.parentElement) {
    if (node === document.documentElement) break;
    const style = getComputedStyle(node);
    if (style.position === 'fixed') break;
    const outer = node.getBoundingClientRect();
    if (style.overflowX !== 'visible') {
      left = Math.max(left, outer.left);
      right = Math.min(right, outer.right);
    }
    if (style.overflowY !== 'visible') {
      top = Math.max(top, outer.top);
      bottom = Math.min(bottom, outer.bottom);
    }
  }
  return { left, right, top, bottom };
}

/** 一对候选的重叠描述；不违规返回空串。口径见 scanOverlap 注释。 */
function pairOverlap(a: HTMLElement, b: HTMLElement, rowNeighbor: number): string {
  const w = window as unknown as HelperWindow;
  let common: Element | null = a.parentElement;
  while (common && !common.contains(b)) common = common.parentElement;
  const ra = w.__ucClipRect(a, common);
  const rb = w.__ucClipRect(b, common);
  const empty = (r: Box) => r.right - r.left <= 1 || r.bottom - r.top <= 1;
  if (empty(ra) || empty(rb)) return '';
  const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
  const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
  if (height <= 0.5) return '';
  if (width > 0.5) return `相交 ${w.__ucSize(width)}×${w.__ucSize(height)}`;
  const centerA = (ra.top + ra.bottom) / 2;
  const centerB = (rb.top + rb.bottom) / 2;
  const otherRow =
    (centerA < rb.top || centerA > rb.bottom) && (centerB < ra.top || centerB > ra.bottom);
  if (!otherRow || -width >= rowNeighbor) return '';
  return `跨行纵向交叠 ${w.__ucSize(height)}（水平间距 ${w.__ucSize(-width)}）`;
}

/**
 * 相邻可点控件命中区重叠（只在 390 宽调用）。命中区 = getBoundingClientRect，再被“只属于自己、
 * 不是两者公共祖先”的 overflow 祖先裁剪（滚动区里被滚走的部分点不到，如弹窗正文被滚到固定页脚下；
 * 同一滚动区里的两个控件一起滚动，不因当前滚动位置漏检）。两类违规（容差 0.5px，贴边不算）：
 * 1. 矩形相交：交叠宽、高都 > 0.5px；
 * 2. 跨行带重叠：两个控件分属上下两行（纵向部分相交，且彼此的纵向中心都不在对方纵向范围内），
 *    纵向交叠 > 0.5px 且水平间距 < rowNeighbor px——当前恰好错开，内容/宽度一变就会叠上。
 * 不比较：祖先/后代（可点卡片包按钮、label 包开关）；label 与其关联控件、同一控件的两个 label；
 * 分属不同固定层（最近的 position:fixed/sticky 祖先不同，如底部导航 vs 被滚到下面的正文）；
 * 不可见、pointer-events:none、视觉隐藏的原生 input、正文行内链接、未关联控件的 label。
 * 禁用控件参与比较：它们同样会挡住相邻控件的点击。
 */
export function scanOverlap(args: {
  exemptions: Exemption[];
  targets: string;
  rowNeighbor: number;
}): RawHit[] {
  const w = window as unknown as HelperWindow;
  const hits: RawHit[] = [];
  const layerOf = (el: Element) => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (/fixed|sticky/.test(getComputedStyle(node).position)) return node;
    }
    return null;
  };
  const controlOf = (el: HTMLElement) => (el instanceof HTMLLabelElement ? el.control : el);
  const items = Array.from(document.querySelectorAll<HTMLElement>(args.targets))
    .filter((el) => !(el instanceof HTMLLabelElement && !el.control) && w.__ucHittable(el))
    .map((el) => ({ el, layer: layerOf(el), control: controlOf(el) }));
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const [a, b] = [items[i], items[j]];
      if (a.layer !== b.layer || a.control === b.control) continue;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const size = w.__ucPairOverlap(a.el, b.el, args.rowNeighbor);
      if (!size) continue;
      const hit = w.__ucHit(a.el, 'overlap', size, args.exemptions);
      hit.selector = `${hit.selector} ⟷ ${w.__ucPath(b.el)}`;
      const rule = args.exemptions.find(
        (item) => item.type === 'overlap' && b.el.matches(item.selector),
      );
      if (!hit.exemptedBy && rule) hit.exemptedBy = rule.selector;
      hits.push(hit);
    }
  }
  return hits;
}
