// manifest.json 组装：只写路径 basename、计数、哈希与版本，不含任何值。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MASKING_RULES_VERSION,
  TABLE_NAMES,
  TOOL_MARKER,
  TOOL_NAME,
  TOOL_VERSION,
} from './constants.ts';

const REQUIRED_CLASSES = [
  'password_hash',
  'v1_ciphertext',
  'plaintext_token',
  'url',
  'host',
  'ip',
  'user_agent',
  'name',
  'hash',
];

export interface FileDigestInfo {
  file: string;
  bytes: number;
  sha256: string;
}

export interface ManifestTableStats {
  rows: number;
  columns_masked: number;
  values_replaced: number;
  values_cleared: number;
  values_regenerated: number;
  notes: string[];
}

export interface ManifestSourceInfo extends FileDigestInfo {
  integrity_check: string;
  table_count: number;
  row_counts: Record<string, number>;
  [key: string]: unknown;
}

export interface ManifestOutputDb extends FileDigestInfo {
  integrity_check: string;
  foreign_key_check: number;
  table_count: number;
  row_counts: Record<string, number>;
}

export interface ManifestSecretKey extends FileDigestInfo {
  generated: boolean;
}

export interface FixtureManifest {
  tool: {
    name: string;
    marker: string;
    version: string;
    masking_rules_version: string;
  };
  generated_at: string;
  source: ManifestSourceInfo;
  output: { db: ManifestOutputDb; secret_key: ManifestSecretKey };
  masking: {
    tables: Record<string, ManifestTableStats>;
    classes: Record<string, number>;
    allowed_clears: Record<string, number>;
    sensitive_equality_hits: number;
  };
  scan: Record<string, unknown> & {
    patterns_version: string;
    hits?: number;
    sensitive_equality_hits: number;
  };
  notes: string[];
}

export interface BuildManifestInput {
  generatedAt: string;
  source: FileDigestInfo;
  outputDb: FileDigestInfo;
  secretKey: FileDigestInfo;
  sourceRowCounts: Record<string, number>;
  outputRowCounts: Record<string, number>;
  sourceIntegrity: string;
  outputIntegrity: string;
  foreignKeyCheck: number;
  masking: {
    tables?: Record<string, Partial<ManifestTableStats>>;
    classes?: Record<string, number>;
    allowedClears?: Record<string, number>;
  };
  scan: Record<string, unknown>;
  sensitiveEqualityHits: number;
  patternsVersion: string;
  notes?: string[];
}

/** 流式哈希：大 DB 不整体读入内存。 */
export function fileDigest(filePath: string): FileDigestInfo {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let bytes = 0;
  try {
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
      bytes += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { file: path.basename(filePath), bytes, sha256: hash.digest('hex') };
}

function normalizeTables(
  tables: Record<string, Partial<ManifestTableStats>> | undefined,
): Record<string, ManifestTableStats> {
  const out: Record<string, ManifestTableStats> = {};
  for (const table of TABLE_NAMES) {
    const entry = tables?.[table] || {};
    out[table] = {
      rows: Number(entry.rows) || 0,
      columns_masked: Number(entry.columns_masked) || 0,
      values_replaced: Number(entry.values_replaced) || 0,
      values_cleared: Number(entry.values_cleared) || 0,
      values_regenerated: Number(entry.values_regenerated) || 0,
      notes: Array.isArray(entry.notes) ? entry.notes.map(String) : [],
    };
  }
  return out;
}

function normalizeClasses(classes: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of REQUIRED_CLASSES) out[name] = Number(classes?.[name]) || 0;
  for (const [name, count] of Object.entries(classes || {})) {
    if (!(name in out)) out[name] = Number(count) || 0;
  }
  return out;
}

function normalizeScan(
  scan: Record<string, unknown> | undefined,
  patternsVersion: string,
): Record<string, unknown> & { patterns_version: string; hits?: number } {
  const out: Record<string, unknown> & { patterns_version: string; hits?: number } = {
    patterns_version: patternsVersion,
  };
  for (const [key, value] of Object.entries(scan || {})) out[key] = value;
  // 与 Number.isFinite(out.hits) 等价：非 number 与 NaN/Infinity 都归 0。
  const hits = out.hits;
  if (!(typeof hits === 'number' && Number.isFinite(hits))) out.hits = 0;
  return out;
}

export function buildManifest({
  generatedAt,
  source,
  outputDb,
  secretKey,
  sourceRowCounts,
  outputRowCounts,
  sourceIntegrity,
  outputIntegrity,
  foreignKeyCheck,
  masking,
  scan,
  sensitiveEqualityHits,
  patternsVersion,
  notes = [],
}: BuildManifestInput): FixtureManifest {
  // 必填，避免调用方漏传时静默写成 0（等值检查是残留证据的一部分）。
  if (!Number.isFinite(Number(sensitiveEqualityHits))) {
    throw new Error('buildManifest 缺少 sensitiveEqualityHits');
  }
  const equalityHits = Number(sensitiveEqualityHits);
  return {
    tool: {
      name: TOOL_NAME,
      marker: TOOL_MARKER,
      version: TOOL_VERSION,
      masking_rules_version: MASKING_RULES_VERSION,
    },
    generated_at: generatedAt,
    source: {
      ...source,
      integrity_check: sourceIntegrity,
      table_count: TABLE_NAMES.length,
      row_counts: sourceRowCounts,
    },
    output: {
      db: {
        ...outputDb,
        integrity_check: outputIntegrity,
        foreign_key_check: foreignKeyCheck,
        table_count: TABLE_NAMES.length,
        row_counts: outputRowCounts,
      },
      secret_key: { ...secretKey, bytes: secretKey.bytes, generated: true },
    },
    masking: {
      tables: normalizeTables(masking?.tables),
      classes: normalizeClasses(masking?.classes),
      allowed_clears: masking?.allowedClears || {},
      sensitive_equality_hits: equalityHits,
    },
    scan: {
      ...normalizeScan(scan, patternsVersion),
      sensitive_equality_hits: equalityHits,
    },
    notes: notes.map(String),
  };
}

export function writeManifest(path: string, manifest: FixtureManifest): string {
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path, text, { mode: 0o600 });
  return text;
}
