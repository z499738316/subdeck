/*
 * 版本域私有入口（S6-6b-2）：公共导出 20 项与 base src/versions.js 名称/typeof/arity
 * 完全一致；根门面只做本文件 re-export。列表/diff/恢复装配在新 core/，其余五域与
 * 私有 shared.js 仍在 src/modules/versions/（父目录私有条目 owner=根门面，0 移交）。
 */
export { listResourceVersions } from './list.js';
export { diffResourceVersions } from './diff.js';
export { restoreResourceVersion } from './restore.js';
export {
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSION_SOURCE_LABELS,
  VERSION_SOURCES,
  VERSIONED_KINDS,
} from '../shared.js';
export {
  aiFlagsForPayload,
  buildVersionPayload,
  versionContentBytes,
  versionPayloadHash,
} from '../payload/index.js';
export { redactUrlsInText } from '../redact/index.js';
export { computeVersionSummary } from '../summary/index.js';
export { recordResourceVersion, recordVersionSafe } from '../record/index.js';
export {
  cleanupAllResourceVersions,
  cleanupResourceVersions,
  startVersionRetention,
  stopVersionRetention,
} from '../retention/index.js';
