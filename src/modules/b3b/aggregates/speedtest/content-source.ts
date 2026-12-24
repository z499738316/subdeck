/*
 * 订阅节点测速：聚合内容数据源（01 不明确点 4）。
 * 与内容质量同源（subscription_content_cache 最近成功正文）；节点投影复用
 * node-stats 的安全解析器（mihomo CST 预检 / singbox JSON），只取 name/type/server/port。
 */
import { parseSingboxOutbounds } from '../node-stats/parse-singbox.js';
import { parseYamlProxies } from '../node-stats/parse-yaml.js';
import type { PlatformDatabase } from '../../../../types/db.js';
import {
  createSpeedtestService,
  type SpeedtestService,
  type SpeedtestServiceOptions,
} from './service.js';

/**
 * 聚合最近一次成功生成的内容（测速数据源，与内容质量同源，01 不明确点 4）：
 * 优先 mihomo、其次 singbox；无缓存或缓存失败态返回 null。
 */
export function readLatestContentSource(
  db: PlatformDatabase,
  aggregateId: number,
): { formatId: 'mihomo' | 'singbox'; body: string } | null {
  try {
    const rows = db
      .prepare(
        `SELECT format_id, content, last_error FROM subscription_content_cache
         WHERE aggregate_id = ? AND format_id IN ('mihomo', 'singbox')
           AND content IS NOT NULL AND last_error IS NULL
         ORDER BY CASE format_id WHEN 'mihomo' THEN 0 ELSE 1 END, cached_at DESC`,
      )
      .all(aggregateId) as Array<{ format_id: string; content: string }>;
    const row = rows[0];
    if (!row || !String(row.content || '').trim()) return null;
    return { formatId: row.format_id as 'mihomo' | 'singbox', body: String(row.content) };
  } catch {
    return null;
  }
}

/** 从聚合最近内容投影当前节点（仅 name/type/server/port；显示名未归一化，落库前归一化）。 */
export async function readCurrentSpeedtestNodes(
  db: PlatformDatabase,
  aggregateId: number,
): Promise<Array<{ name: string; protocol: string; server: string; port: number }> | null> {
  const source = readLatestContentSource(db, aggregateId);
  if (!source) return null;
  try {
    // 复用 node-stats 的安全解析器（CST 预检/资源上限与内容质量一致，不另写解析）。
    const raw =
      source.formatId === 'singbox'
        ? parseSingboxOutbounds(source.body)
        : await parseYamlProxies(source.body, {});
    return (raw ?? [])
      .filter(
        (node): node is Record<string, unknown> =>
          Boolean(node) && typeof node === 'object' && !Array.isArray(node),
      )
      .map((node) => ({
        name: typeof node.name === 'string' ? node.name : '',
        protocol: typeof node.type === 'string' ? node.type.trim().toLowerCase() : '',
        server: String(node.server ?? '').trim(),
        port: Number(node.port),
      }))
      .filter((node) => node.protocol && node.server && Number.isInteger(node.port));
  } catch {
    return null;
  }
}

/** 测速 API 面（路由层消费；id 归一 + 内容/节点读取走本模块私有 helper）。 */
interface CtxLike {
  db: PlatformDatabase;
  speedtest: SpeedtestService;
}

export function createSpeedtestApi(ctx: CtxLike) {
  return {
    trigger: (id: unknown, source: { formatId: 'mihomo' | 'singbox'; body: string }) =>
      ctx.speedtest.trigger(Number(id), source),
    retestNode: (
      id: unknown,
      nodeName: string,
      node: { protocol: string; server: string; port: number },
    ) => ctx.speedtest.retestNode(Number(id), nodeName, node),
    view: (id: unknown, currentNodes: Parameters<SpeedtestService['view']>[1] | null) =>
      ctx.speedtest.view(Number(id), currentNodes),
    readContentSource: (id: unknown) => readLatestContentSource(ctx.db, Number(id)),
    readCurrentNodes: (id: unknown) => readCurrentSpeedtestNodes(ctx.db, Number(id)),
  };
}

/** 测试注入口：仅测试在组装前调用；生产不调用（undefined）。 */
let injectedProbeDeps: SpeedtestServiceOptions['probeDeps'] | undefined;

/** 注入探测 seam（netConnect/lookup 等）；返回恢复函数。仅测试使用。 */
export function injectSpeedtestProbeDeps(deps: SpeedtestServiceOptions['probeDeps'] | undefined) {
  const previous = injectedProbeDeps;
  injectedProbeDeps = deps;
  return () => {
    injectedProbeDeps = previous;
  };
}

/** 组装测速运行时（服务 + 对外 API 面）；聚合服务只持有这一个句柄。 */
export function createSpeedtestRuntime(db: PlatformDatabase) {
  const service = createSpeedtestService({ db, probeDeps: injectedProbeDeps });
  return Object.assign(service, { api: () => createSpeedtestApi({ db, speedtest: service }) });
}

export type SpeedtestRuntime = ReturnType<typeof createSpeedtestRuntime>;
