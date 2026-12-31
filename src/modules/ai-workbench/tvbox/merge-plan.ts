/*
 * TVBox 站点合并计划构建（Phase 4 批 6；从 merge.ts 拆出）：
 * 去重回退链复用旧纯函数（siteIdentity / liveIdentity），返回新增与跳过清单。
 */
import { liveIdentity, siteIdentity } from '../../ai-tools/tools/shared.js';
import { TVBOX_MESSAGES } from './messages.js';
import {
  validateLiveInput,
  validateSiteInput,
  type AddedLive,
  type AddedSite,
  type SkippedItem,
} from './merge-validate.js';

export interface MergePlan {
  addedSites: AddedSite[];
  addedLives: AddedLive[];
  skippedItems: SkippedItem[];
  skippedSites: number;
  skippedLives: number;
  nextConfig: Record<string, unknown>;
}

interface SiteMergeResult {
  ok: boolean;
  addedSites: AddedSite[];
  skippedSites: number;
  skippedItems: SkippedItem[];
  error?: string;
}

function mergeSites(
  existingSites: Record<string, unknown>[],
  rawSites: unknown[],
): SiteMergeResult {
  const usedKeys = new Set(
    existingSites
      .map((site) =>
        String((site as { key?: unknown }).key ?? '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  const existingIds = new Set(existingSites.map((site) => siteIdentity(site)));
  const batchIds = new Set<string>();
  const addedSites: AddedSite[] = [];
  const skippedItems: SkippedItem[] = [];
  let skippedSites = 0;
  for (const raw of rawSites) {
    const checked = validateSiteInput(raw, usedKeys);
    if (checked.error || !checked.site) {
      return {
        ok: false,
        addedSites,
        skippedSites,
        skippedItems,
        error: checked.error ?? '站点校验未通过',
      };
    }
    const site = checked.site;
    const identity = siteIdentity({ api: site.api, key: site.key, name: site.name });
    if (existingIds.has(identity) || batchIds.has(identity)) {
      skippedSites += 1;
      skippedItems.push({
        kind: 'site',
        name: site.name,
        reason: existingIds.has(identity) ? '与现有重复' : '与本次重复',
      });
      continue;
    }
    batchIds.add(identity);
    addedSites.push(site);
  }
  return { ok: true, addedSites, skippedSites, skippedItems };
}

function mergeLives(
  existingLives: Record<string, unknown>[],
  rawLives: unknown[],
): {
  ok: boolean;
  addedLives: AddedLive[];
  skippedLives: number;
  skippedItems: SkippedItem[];
  error?: string;
} {
  const existingIds = new Set(existingLives.map((live) => liveIdentity(live)));
  const batchIds = new Set<string>();
  const addedLives: AddedLive[] = [];
  const skippedItems: SkippedItem[] = [];
  let skippedLives = 0;
  for (const raw of rawLives) {
    const checked = validateLiveInput(raw);
    if (checked.error || !checked.live) {
      return {
        ok: false,
        addedLives,
        skippedLives,
        skippedItems,
        error: checked.error ?? '直播源校验未通过',
      };
    }
    const live = checked.live;
    const identity = liveIdentity({ url: live.url, name: live.name });
    if (existingIds.has(identity) || batchIds.has(identity)) {
      skippedLives += 1;
      skippedItems.push({
        kind: 'live',
        name: live.name,
        reason: existingIds.has(identity) ? '与现有重复' : '与本次重复',
      });
      continue;
    }
    batchIds.add(identity);
    addedLives.push(live);
  }
  return { ok: true, addedLives, skippedLives, skippedItems };
}

export function planMerge(
  parsed: Record<string, unknown>,
  existingSites: Record<string, unknown>[],
  existingLives: Record<string, unknown>[],
  rawSites: unknown[],
  rawLives: unknown[],
): { ok: true; plan: MergePlan } | { ok: false; errors: string[] } {
  const sites = mergeSites(existingSites, rawSites);
  if (!sites.ok) return { ok: false, errors: [sites.error ?? '站点校验未通过'] };
  const lives = mergeLives(existingLives, rawLives);
  if (!lives.ok) return { ok: false, errors: [lives.error ?? '直播源校验未通过'] };
  if (sites.addedSites.length === 0 && lives.addedLives.length === 0) {
    return { ok: false, errors: [TVBOX_MESSAGES.allDuplicate] };
  }
  const nextConfig = {
    ...parsed,
    sites: [...existingSites, ...sites.addedSites.map((site) => ({ ...site.config }))],
    lives: [...existingLives, ...lives.addedLives.map((live) => ({ ...live.config }))],
  };
  return {
    ok: true,
    plan: {
      addedSites: sites.addedSites,
      addedLives: lives.addedLives,
      skippedItems: [...sites.skippedItems, ...lives.skippedItems],
      skippedSites: sites.skippedSites,
      skippedLives: lives.skippedLives,
      nextConfig,
    },
  };
}
