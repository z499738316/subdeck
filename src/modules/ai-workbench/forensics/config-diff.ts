/*
 * 版本对比 `diff_config_version`（Phase 4 批 1，R-04 / R-06 / R-11 / AC-05）：
 * - 入参 objectType=resource|aggregate + 正整数 id + fromVersionNo/toVersionNo（旧在前）；
 * - 资源对比经 b3b 资源版本服务 diff（解密只发生在 b3b 版本域内），只回 add/del 行
 *   （丢弃 equal/gap 上下文）、≤200 行、单行 ≤200 码点；fields 只允许 behavior/format；
 * - 聚合对比只读 aggregate_versions 的 config_json（脱敏快照，不读密文表），只回
 *   summary 类别（顶层五段/四段变更键）+ 前后字节数；绝不调用或透传 fromText/toText/content；
 * - string 叶子 URL / IPv4 由模板归零，凭据样式由 finishForensicsResult 失败关闭；
 * - ai_model 资源固定文案拒绝；省略快照聚合返回「未保存完整内容，无法对比」。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isOmittedSnapshot } from '../../../shared/version-redaction.js';
import { projectStoredSnapshot } from '../../b3b/aggregates/version-content.js';
import { ToolDispatchError } from '../tools/types.js';
import { resolveAggregateVersionRow, resolveResourceVersionRow } from './config-version-rows.js';
import type { ConfigHistoryPort } from './config-types.js';
import {
  aggregateFields,
  cleanDiffText,
  cleanText,
  projectResourceFields,
  projectResourceLines,
  resourceDiffProjection,
  aggregateDiffProjection,
  type RawDiffField,
} from './config-diff-projection.js';

export interface ConfigDiffDeps {
  configHistory?: ConfigHistoryPort;
}

interface DiffCounts {
  added: number;
  removed: number;
  changedFields: number;
  fromBytes: number;
  toBytes: number;
  cut: boolean;
  redacted: boolean;
}

interface VersionMeta {
  versionNo: number;
  createdAt: string;
  actor: string;
  origin: string;
  contentBytes: number;
}

function emptyCounts(): DiffCounts {
  return {
    added: 0,
    removed: 0,
    changedFields: 0,
    fromBytes: 0,
    toBytes: 0,
    cut: false,
    redacted: false,
  };
}

function errorResult(
  objectType: string,
  objectId: number,
  objectKind: string,
  error: string,
  message: string,
  note = '',
): Record<string, unknown> {
  return {
    found: false,
    error,
    message,
    objectType,
    objectId,
    objectKind,
    from: null,
    to: null,
    identical: false,
    counts: emptyCounts(),
    lines: [],
    fields: [],
    note,
  };
}

function metaOf(row: {
  versionNo: number;
  createdAt: string;
  actor: string;
  source: string;
  contentBytes: number;
}): VersionMeta {
  return {
    versionNo: row.versionNo,
    createdAt: row.createdAt,
    actor: row.actor,
    origin: row.source,
    contentBytes: row.contentBytes,
  };
}

function parseSnapshotJson(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text || '{}') as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function resourceCounts(
  diff: Record<string, unknown>,
  fromRow: { contentBytes: number },
  toRow: { contentBytes: number },
  projectedLines: ReturnType<typeof projectResourceLines>,
  fields: ReturnType<typeof projectResourceFields>,
  identical: boolean,
): DiffCounts {
  const countsRaw = (diff.counts ?? {}) as Record<string, unknown>;
  const redactionRaw = (diff.redaction ?? {}) as Record<string, unknown>;
  return {
    added: identical ? 0 : Number(countsRaw.addedLines) || 0,
    removed: identical ? 0 : Number(countsRaw.removedLines) || 0,
    changedFields: identical ? 0 : fields.length,
    fromBytes: fromRow.contentBytes,
    toBytes: toRow.contentBytes,
    cut: identical ? false : diff.truncated === true || projectedLines.truncated,
    redacted:
      !identical &&
      (redactionRaw.applied === true ||
        projectedLines.sensitive ||
        (Array.isArray(diff.fields) &&
          (diff.fields as RawDiffField[]).some((field) => field.redacted === true))),
  };
}

function resourceDiffBody(
  resourceId: number,
  kind: string,
  fromRow: {
    contentBytes: number;
    versionNo: number;
    createdAt: string;
    actor: string;
    source: string;
  },
  toRow: {
    contentBytes: number;
    versionNo: number;
    createdAt: string;
    actor: string;
    source: string;
  },
  diff: Record<string, unknown>,
): Record<string, unknown> {
  const projectedLines = projectResourceLines(diff.lines);
  const fields = projectResourceFields(diff.fields);
  const identical = diff.identical === true;
  return {
    found: true,
    error: '',
    message: '',
    objectType: 'resource',
    objectId: resourceId,
    objectKind: kind,
    from: metaOf(fromRow),
    to: metaOf(toRow),
    identical,
    counts: resourceCounts(diff, fromRow, toRow, projectedLines, fields, identical),
    lines: identical
      ? []
      : projectedLines.lines.map((line) => ({
          change: line.type,
          text: line.text,
          sensitive: line.sensitive,
        })),
    fields: identical ? [] : fields,
    note: '',
  };
}

function diffResource(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  deps: ConfigDiffDeps,
): Record<string, unknown> {
  const resourceId = Number(args.id);
  const resource = db
    .prepare('SELECT id, name, kind FROM resources WHERE id = ?')
    .get(resourceId) as { id: number; name: string; kind: string } | undefined;
  if (!resource) return errorResult('resource', resourceId, '', 'not_found', '对象或版本不存在');
  const kind = cleanText(resource.kind, 30);
  if (resource.kind === 'ai_model') {
    return errorResult(
      'resource',
      resourceId,
      kind,
      'ai_model_unsupported',
      'AI 模型资源不提供版本对比',
    );
  }
  const fromRow = resolveResourceVersionRow(db, resourceId, args.fromVersionNo);
  const toRow = resolveResourceVersionRow(db, resourceId, args.toVersionNo);
  if (!fromRow || !toRow) {
    return errorResult('resource', resourceId, kind, 'not_found', '对象或版本不存在');
  }
  if (!deps.configHistory) {
    return errorResult('resource', resourceId, kind, 'unavailable', '版本对比服务未装配');
  }
  let diff: Record<string, unknown>;
  try {
    diff = deps.configHistory.diffResourceVersions(resourceId, fromRow.id, toRow.id) as Record<
      string,
      unknown
    >;
  } catch {
    return errorResult('resource', resourceId, kind, 'diff_failed', '版本对比失败');
  }
  return resourceDiffBody(resourceId, kind, fromRow, toRow, diff);
}

function diffAggregate(
  db: PlatformDatabase,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const aggregateId = Number(args.id);
  const target = db
    .prepare('SELECT id, name, kind FROM aggregates WHERE id = ?')
    .get(aggregateId) as { id: number; name: string; kind: string } | undefined;
  if (!target) return errorResult('aggregate', aggregateId, '', 'not_found', '对象或版本不存在');
  const kind = cleanText(target.kind, 30);
  const fromRow = resolveAggregateVersionRow(db, aggregateId, args.fromVersionNo);
  const toRow = resolveAggregateVersionRow(db, aggregateId, args.toVersionNo);
  if (!fromRow || !toRow) {
    return errorResult('aggregate', aggregateId, kind, 'not_found', '对象或版本不存在');
  }
  const rawFrom = parseSnapshotJson(fromRow.rawConfigJson);
  const rawTo = parseSnapshotJson(toRow.rawConfigJson);
  if (!rawFrom || !rawTo || isOmittedSnapshot(rawFrom) || isOmittedSnapshot(rawTo)) {
    return errorResult(
      'aggregate',
      aggregateId,
      kind,
      'version_omitted',
      '该版本未保存完整内容，无法对比',
    );
  }
  const fromSnapshot = projectStoredSnapshot(kind, rawFrom) as Record<string, unknown>;
  const toSnapshot = projectStoredSnapshot(kind, rawTo) as Record<string, unknown>;
  const identical = fromRow.contentHash === toRow.contentHash;
  const fields = identical ? [] : aggregateFields(kind, fromSnapshot, toSnapshot);
  return {
    found: true,
    error: '',
    message: '',
    objectType: 'aggregate',
    objectId: aggregateId,
    objectKind: kind,
    from: metaOf(fromRow),
    to: metaOf(toRow),
    identical,
    counts: {
      added: 0,
      removed: 0,
      changedFields: fields.length,
      fromBytes: fromRow.contentBytes,
      toBytes: toRow.contentBytes,
      cut: false,
      redacted: !identical,
    },
    lines: [],
    fields,
    note: '聚合版本对比仅显示字段类别与前后字节数；完整差异请到聚合页面版本对比查看',
  };
}

/** 版本对比只读入口（入参已由 validateArgs 校验）。 */
export function diffConfigVersion(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  deps: ConfigDiffDeps = {},
): Record<string, unknown> {
  const fromNo = Number(args.fromVersionNo);
  const toNo = Number(args.toVersionNo);
  if (
    !Number.isSafeInteger(fromNo) ||
    !Number.isSafeInteger(toNo) ||
    fromNo < 1 ||
    toNo < 1 ||
    fromNo >= toNo
  ) {
    throw new ToolDispatchError('invalid_args', '版本范围无效：旧版本须在前');
  }
  if (args.objectType === 'resource') return diffResource(db, args, deps);
  if (args.objectType === 'aggregate') return diffAggregate(db, args);
  throw new ToolDispatchError('invalid_args', '对象类型不在可选值范围内');
}

export { resourceDiffProjection, aggregateDiffProjection, cleanDiffText };
