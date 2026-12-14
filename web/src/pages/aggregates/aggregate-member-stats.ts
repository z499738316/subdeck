import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';

/** TVBox 聚合成员统计：customResourceIds 关联已启用的 TVBox 资源，汇总站点/直播。 */
export interface TvboxMemberStats {
  resources: number;
  sites: number;
  lives: number;
}

function numberIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

function resourceNumber(resource: Resource, key: string): number {
  const value = (resource.stats as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * TVBox 聚合成员：只统计 config.customResourceIds 中已存在且已启用的 TVBox 资源
 * （停用资源不参与生成，见 tvbox-aggregates 构建口径）。资源未加载或无成员返回 null，
 * 由调用方回退现有 源/资源/到期 事实，避免把“未加载”显示成假 0。
 * config.sources 是外链且前端没有其站点/直播统计，不参与汇总。
 */
export function tvboxMemberStats(
  aggregate: Aggregate,
  resources?: Resource[] | null,
): TvboxMemberStats | null {
  if (aggregate.kind !== 'tvbox' || !resources) return null;
  const ids = numberIds(aggregate.config?.customResourceIds);
  if (!ids.length) return null;
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  const members: Resource[] = [];
  for (const id of ids) {
    const resource = byId.get(id);
    if (resource && resource.kind === 'tvbox_json' && resource.enabled) members.push(resource);
  }
  if (!members.length) return null;
  let sites = 0;
  let lives = 0;
  for (const member of members) {
    sites += resourceNumber(member, 'sites');
    lives += resourceNumber(member, 'lives');
  }
  return { resources: members.length, sites, lives };
}

/**
 * 书源聚合的成员书源数：selected 按 config.resourceIds、all 按全部书源资源，
 * 只统计已启用资源（停用资源不参与生成）。资源未加载返回 null，事实项整项省略。
 */
export function bookSourceMemberCount(
  aggregate: Aggregate,
  resources?: Resource[] | null,
): number | null {
  if (aggregate.kind !== 'book_source' || !resources) return null;
  const available = resources.filter(
    (resource) => resource.kind === 'legado_book_source' && resource.enabled,
  );
  const members =
    aggregate.config?.mode === 'all'
      ? available
      : (() => {
          const ids = new Set(numberIds(aggregate.config?.resourceIds));
          return available.filter((resource) => ids.has(resource.id));
        })();
  return members.reduce((sum, resource) => sum + resourceNumber(resource, 'bookSources'), 0);
}
