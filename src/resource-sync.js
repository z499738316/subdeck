/*
 * 第三方来源自动同步门面（S4-19 实现整迁 src/modules/resources/sync/，
 * owner=src/resource-sync.js）。
 *
 * syncDueResources 按原顺序分段（主循环 + syncOneResource 全链），单飞/
 * 每轮 5 条/4MB/revision CAS/通知脱敏语义零变化；running/timer 单例随实现
 * 唯一。本文件只做纯 re-export，公共导出名/typeof/arity 与 stats 键序零
 * 变化；server.js 等 importer 继续经本门面取实现。
 */
export {
  syncDueResources,
  startResourceSync,
  stopResourceSync,
} from './modules/resources/sync/index.js';
