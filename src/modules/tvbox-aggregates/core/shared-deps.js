/*
 * TVBox 聚合域既有私有目录桥（S6-6b-2）：把 index/（原 modules/tvbox/index/，
 * 本批整目录迁入 modules/tvbox-aggregates/index/）的多仓索引构建集中转出。
 * 本文件只做 import/re-export，不含领域逻辑；它是 index/ 的唯一 owner（PRIVATE_DIRS）。
 */
export { buildTvboxIndex } from '../index/build.js';
