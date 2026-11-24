/*
 * TVBox 聚合域私有入口（S6-6b-2）：公共导出 6 项与 base src/tvbox-aggregates.js
 * 名称/typeof/arity 完全一致；根门面只做本文件 re-export。
 * 多仓索引构建在 ../index/（本批自 modules/tvbox/index/ 整目录迁入），
 * 规格解析/缓存/构建/预览/清理在新 core/ 文件。
 */
export { buildTvboxIndex } from './shared-deps.js';
export { buildTvboxAggregateBody } from './aggregate-body.js';
export { buildTvboxMergedBody } from './merged-body.js';
export { previewTvboxAggregate } from './preview.js';
export { clearTvboxCache, getTvboxCacheInfo } from './cache.js';
