import { logVersionError, parsePositiveInt, VERSIONED_KINDS, versionError } from '../shared.js';
import {
  aiFlagsForPayload,
  buildVersionPayload,
  clonePlainObject,
  normalizePayloadKind,
  versionPayloadHash,
} from '../payload/index.js';
import {
  buildVersionRow,
  decryptVersionPayload,
  insertVersionRow,
  latestVersionRow,
  rowToVersionMeta,
} from '../record/index.js';
import { cleanupResourceVersions } from '../retention/index.js';
import { computeVersionSummary } from '../summary/index.js';
import { createRestoreResourceVersion } from '../restore.js';
import { requireResource } from './resource.js';

/*
 * 版本恢复装配（S6-6b-2 自 src/versions.js 移出）。
 * 冻结 deps 与 base 逐项一致；恢复仍在 SQLite 事务内完成由 restore.js 负责。
 */

export const restoreResourceVersion = createRestoreResourceVersion(
  Object.freeze({
    requireResource,
    parsePositiveInt,
    versionError,
    decryptVersionPayload,
    normalizePayloadKind,
    VERSIONED_KINDS,
    buildVersionPayload,
    versionPayloadHash,
    aiFlagsForPayload,
    clonePlainObject,
    latestVersionRow,
    computeVersionSummary,
    buildVersionRow,
    insertVersionRow,
    rowToVersionMeta,
    logVersionError,
    cleanupResourceVersions,
  }),
);
