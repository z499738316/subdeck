/*
 * TVBox 聚合缓存与输出（S6-6b-2 门面化；实现整迁 src/modules/tvbox-aggregates/core/）。
 *
 * 聚合输出的是多仓索引（urls），不是合并后的线路配置。每个 urls 项都是一个可被
 * TVBox 客户端直接拉取的 TVBox 单资源地址；单配置源使用 Sub-Deck 自己的公开地址，
 * 旧版聚合里保存的远程地址原样输出。缓存分内存与 SQLite 两层（语义零变化）。
 *
 * S6-6b-2：规格解析/缓存/多仓与单仓构建/预览移入 core/；既有 modules/tvbox/index/
 * 整目录迁至 modules/tvbox-aggregates/index/（相对 ../../../tvbox.js 深度不变），
 * owner 移交 core/shared-deps.js。本文件只做 re-export，公共导出名称/typeof/arity
 * 不变，importer 零改动。
 */
export {
  buildTvboxAggregateBody,
  buildTvboxIndex,
  buildTvboxMergedBody,
  clearTvboxCache,
  getTvboxCacheInfo,
  previewTvboxAggregate,
} from './modules/tvbox-aggregates/core/index.js';
