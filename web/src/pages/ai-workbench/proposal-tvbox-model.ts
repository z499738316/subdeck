/**
 * TVBox 批量提案结构识别与类型化投影（Phase 4 批 6，02-ui §3.3）：
 * - 只按 diff 白名单结构判定（合并：addedSites/addedLives/skippedItems；删除：removedSites/nameOnly）；
 * - 结构不符返回 null，调用方回退通用渲染；不抛错；
 * - 全部字段只读消费，前端不计算去重/匹配/计数。
 */
export const TVBOX_MERGE_DIFF_KEYS = ['addedSites', 'addedLives', 'skippedItems'] as const;
export const TVBOX_REMOVE_DIFF_KEYS = ['removedSites', 'nameOnly'] as const;
export const TVBOX_BLOCK_PAGE = 8;
export const TVBOX_BLOCK_STEP = 20;
export const TVBOX_RECOVERY_SENTENCE =
  '执行成功后记录资源版本；若版本记录成功，可在资源页版本历史或对话中回滚；版本保留受资源版本策略限制';

export interface TvboxSiteBlock {
  alias: string;
  name: string;
  siteType: number | null;
  api: string;
  extPreview: string;
  extChars: number;
}

export interface TvboxLiveBlock {
  name: string;
  link: string;
}

export interface TvboxSkippedItem {
  kind: 'site' | 'live';
  name: string;
  reason: string;
}

export interface TvboxRemovedSite {
  alias: string;
  name: string;
  siteType: number | null;
  api: string;
}

export interface TvboxDuplicateName {
  name: string;
  alias: string;
}

export interface TvboxMergeView {
  type: 'merge';
  before: { sites: number | null; lives: number | null };
  after: { sites: number | null; lives: number | null };
  addedSites: TvboxSiteBlock[];
  addedLives: TvboxLiveBlock[];
  skippedSites: number | null;
  skippedLives: number | null;
  skippedItems: TvboxSkippedItem[];
}

export interface TvboxRemoveView {
  type: 'remove';
  beforeSites: number | null;
  afterSites: number | null;
  removedSites: TvboxRemovedSite[];
  nameOnly: boolean;
  duplicateNames: TvboxDuplicateName[];
}

export type TvboxView = TvboxMergeView | TvboxRemoveView;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseSiteBlock(raw: unknown): TvboxSiteBlock | null {
  if (!isRecord(raw)) return null;
  const alias = textOf(raw.alias);
  const name = textOf(raw.name);
  if (alias === '' && name === '') return null;
  const extChars = numberOrNull(raw.extChars) ?? 0;
  return {
    alias,
    name,
    siteType: numberOrNull(raw.siteType),
    api: textOf(raw.api),
    extPreview: textOf(raw.extPreview),
    extChars: extChars < 0 ? 0 : extChars,
  };
}

function parseSiteBlocks(value: unknown): TvboxSiteBlock[] | null {
  if (!Array.isArray(value)) return null;
  return value.map(parseSiteBlock).filter((item): item is TvboxSiteBlock => item !== null);
}

function parseLiveBlocks(value: unknown): TvboxLiveBlock[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter(isRecord)
    .map((raw) => ({ name: textOf(raw.name), link: textOf(raw.link) }))
    .filter((item) => item.name !== '' || item.link !== '');
}

function parseSkippedItems(value: unknown): TvboxSkippedItem[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter(isRecord)
    .map((raw) => ({
      kind: raw.kind === 'live' ? ('live' as const) : ('site' as const),
      name: textOf(raw.name),
      reason: textOf(raw.reason),
    }))
    .filter((item) => item.name !== '' || item.reason !== '');
}

function parseRemovedSites(value: unknown): TvboxRemovedSite[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter(isRecord)
    .map((raw) => ({
      alias: textOf(raw.alias),
      name: textOf(raw.name),
      siteType: numberOrNull(raw.siteType),
      api: textOf(raw.api),
    }))
    .filter((item) => item.alias !== '' || item.name !== '');
}

function parseDuplicateNames(value: unknown): TvboxDuplicateName[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((raw) => ({ name: textOf(raw.name), alias: textOf(raw.alias) }))
    .filter((item) => item.name !== '' || item.alias !== '');
}

/** diff 结构 → TVBox 视图；结构不符返回 null（回退通用渲染）。 */
export function tvboxViewOf(proposal: { diff?: unknown }): TvboxView | null {
  const diff = proposal?.diff;
  if (!isRecord(diff)) return null;
  if (
    Array.isArray(diff.addedSites) &&
    Array.isArray(diff.addedLives) &&
    Array.isArray(diff.skippedItems)
  ) {
    if (!Object.hasOwn(diff, 'addedSites')) return null;
    const addedSites = parseSiteBlocks(diff.addedSites);
    const addedLives = parseLiveBlocks(diff.addedLives);
    const skippedItems = parseSkippedItems(diff.skippedItems);
    if (addedSites === null || addedLives === null || skippedItems === null) return null;
    const before = isRecord(diff.before) ? diff.before : {};
    const after = isRecord(diff.after) ? diff.after : {};
    return {
      type: 'merge',
      before: { sites: numberOrNull(before.sites), lives: numberOrNull(before.lives) },
      after: { sites: numberOrNull(after.sites), lives: numberOrNull(after.lives) },
      addedSites,
      addedLives,
      skippedSites: numberOrNull(diff.skippedSites),
      skippedLives: numberOrNull(diff.skippedLives),
      skippedItems,
    };
  }
  if (Array.isArray(diff.removedSites) && typeof diff.nameOnly === 'boolean') {
    const removedSites = parseRemovedSites(diff.removedSites);
    if (removedSites === null) return null;
    const before = isRecord(diff.before) ? diff.before : {};
    const after = isRecord(diff.after) ? diff.after : {};
    return {
      type: 'remove',
      beforeSites: numberOrNull(before.sites),
      afterSites: numberOrNull(after.sites),
      removedSites,
      nameOnly: diff.nameOnly,
      duplicateNames: parseDuplicateNames(diff.duplicateNames),
    };
  }
  return null;
}

export function isTvboxMerge(proposal: { diff?: unknown }): boolean {
  return tvboxViewOf(proposal)?.type === 'merge';
}

export function isTvboxSitesRemove(proposal: { diff?: unknown }): boolean {
  return tvboxViewOf(proposal)?.type === 'remove';
}

export function tvboxMergeCountsText(view: TvboxMergeView): string {
  const a = view.before.sites ?? 0;
  const b = view.after.sites ?? 0;
  const c = view.before.lives ?? 0;
  const d = view.after.lives ?? 0;
  return `站点 ${a} → ${b} · 直播源 ${c} → ${d}`;
}

export function tvboxRemoveCountsText(view: TvboxRemoveView): string {
  const a = view.beforeSites ?? 0;
  const b = view.afterSites ?? 0;
  return `站点 ${a} → ${b}`;
}

/** 折叠批次：把多段块合并成统一顺序（合并：站点→直播源→跳过项；删除：重名行→删除项）。 */
export type TvboxBlock =
  | { type: 'site'; site: TvboxSiteBlock }
  | { type: 'live'; live: TvboxLiveBlock }
  | { type: 'skipped'; item: TvboxSkippedItem }
  | { type: 'duplicate'; item: TvboxDuplicateName }
  | { type: 'removed'; site: TvboxRemovedSite };

export function tvboxBlocks(view: TvboxView): TvboxBlock[] {
  if (view.type === 'merge') {
    return [
      ...view.addedSites.map((site): TvboxBlock => ({ type: 'site', site })),
      ...view.addedLives.map((live): TvboxBlock => ({ type: 'live', live })),
      ...view.skippedItems.map((item): TvboxBlock => ({ type: 'skipped', item })),
    ];
  }
  return [
    ...view.duplicateNames.map((item): TvboxBlock => ({ type: 'duplicate', item })),
    ...view.removedSites.map((site): TvboxBlock => ({ type: 'removed', site })),
  ];
}

/** 确认弹窗资源名：书名号优先，兜底去除句首动词后的对象名或原题。 */
export function tvboxResourceName(title: string): string {
  const quoted = /「([^」]{1,120})」/.exec(title);
  if (quoted) return quoted[1];
  return title;
}
