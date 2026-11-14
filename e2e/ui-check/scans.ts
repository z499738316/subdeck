/*
 * ui:check 浏览器端检测函数：由 Playwright 序列化后在页面里执行，函数体内不能引用模块作用域。
 * 公共工具先经 installHelpers() 挂到 window.__uc*，三类扫描函数通过 window 调用。
 * 口径（容差 1px）见任务 01 AC-01：overflow / touch（仅 390 宽）/ vertical。
 */

export type ViolationType = 'overflow' | 'touch' | 'vertical';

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
}

type HelperWindow = Window & {
  __ucPath(el: Element): string;
  __ucSize(value: number): number;
  __ucVisible(el: Element): boolean;
  __ucHit(el: Element, type: ViolationType, size: string, exemptions: Exemption[]): RawHit;
  __ucTouchable(el: HTMLElement): boolean;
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

/** 触控候选过滤：禁用、不可见、视觉隐藏的原生 input、正文段落内的行内文字链接都不算。 */
function isTouchable(el: HTMLElement): boolean {
  const w = window as unknown as HelperWindow;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  if (!w.__ucVisible(el)) return false;
  const style = getComputedStyle(el);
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

/** 注入公共工具；每次导航后需重新注入。 */
export function helperSource(): string {
  return [
    `window.__ucPath = ${elementPath.toString()};`,
    `window.__ucSize = (value) => Math.round(value * 10) / 10;`,
    `window.__ucVisible = ${isVisible.toString()};`,
    `window.__ucHit = ${makeHit.toString()};`,
    `window.__ucTouchable = ${isTouchable.toString()};`,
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

/** 触控目标（只在 390 宽调用）：宽或高 < 40 判违规。 */
export function scanTouch(args: { exemptions: Exemption[]; targets: string }): RawHit[] {
  const w = window as unknown as HelperWindow;
  const hits: RawHit[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(args.targets))) {
    if (!w.__ucTouchable(el)) continue;
    const rect = el.getBoundingClientRect();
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
