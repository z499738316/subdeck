/* B3b 资源版本纯能力出口（复制自 modules/versions 纯实现，避免跨域私有依赖）。 */
export {
  aiFlagsForPayload,
  buildVersionPayload,
  changedFieldKeys,
  clonePlainObject,
  normalizePayloadKind,
  payloadFieldValue,
  versionContentBytes,
  versionPayloadHash,
} from './versions/payload.js';
export { computeVersionSummary } from './versions/summary.js';
export { createDiffLinesForPayload } from './versions/diff.js';
export { buildLineDisplay, collectSensitiveKeys, redactDeepWithFlag } from './versions/redact.js';
export {
  VERSIONED_KINDS,
  VERSION_NOTE,
  VERSION_PAYLOAD_VERSION,
  VERSION_SOURCES,
  logVersionError,
  parsePositiveInt,
  splitLines,
  versionError,
} from './versions/shared.js';
export { createRestoreResourceVersion } from './versions/restore.js';
