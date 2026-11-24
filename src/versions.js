/*
 * 资源配置版本历史（S6-6b-2 门面化；实现整迁 src/modules/versions/core/）。
 *
 * 设计要点（随实现迁移，语义零变化）：
 * - 只有 6 类资源进入版本历史；聚合、代理订阅、设置、通知渠道不记录。
 * - payload 只含版本化字段，整体 AES-256-GCM 加密后落库；列表/日志接口不返回密文。
 * - 版本写入失败不影响已成功的保存/同步主流程，调用方只拿到 warning。
 * - 恢复在一个 SQLite 事务内完成内容更新 + 新版本写入，失败整体回滚。
 *
 * S6-6b-2：列表/diff/恢复装配移入 core/（父目录私有条目已覆盖，0 owner 移交）；
 * 本文件只做 re-export，公共导出名称/typeof/arity 不变。
 */
export {
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSION_SOURCE_LABELS,
  VERSION_SOURCES,
  VERSIONED_KINDS,
  aiFlagsForPayload,
  buildVersionPayload,
  cleanupAllResourceVersions,
  cleanupResourceVersions,
  computeVersionSummary,
  diffResourceVersions,
  listResourceVersions,
  recordResourceVersion,
  recordVersionSafe,
  redactUrlsInText,
  restoreResourceVersion,
  startVersionRetention,
  stopVersionRetention,
  versionContentBytes,
  versionPayloadHash,
} from './modules/versions/core/index.js';
