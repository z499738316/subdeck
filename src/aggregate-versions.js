/*
 * 整包配置（kind=profile）版本历史根门面（S6-6 方案 A+）。
 *
 * 实现：业务编排/row 映射在 `src/modules/aggregate-versions/`，SQL 数据访问在
 * `src/db/aggregate-versions.js` 并经 `src/db.js` 门面导出。本文件保持纯 re-export，
 * importer（server.js、aggregates 域、测试）路径与导出面不变。
 */
export {
  AGGREGATE_VERSION_SOURCES,
  AGGREGATE_VERSION_SOURCE_LABELS,
  AGGREGATE_VERSION_NOTE,
} from './modules/aggregate-versions/shared.js';

export {
  recordAggregateVersion,
  recordAggregateVersionSafe,
  listAggregateVersions,
  diffAggregateVersions,
  restoreAggregateVersion,
} from './modules/aggregate-versions/operations.js';

export {
  cleanupAggregateVersions,
  cleanupAllAggregateVersions,
  startAggregateVersionRetention,
  stopAggregateVersionRetention,
} from './modules/aggregate-versions/retention.js';
