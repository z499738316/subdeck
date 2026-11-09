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
} from './constants.mjs';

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

/** 流式哈希：大 DB 不整体读入内存。 */
export function fileDigest(filePath) {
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

function normalizeTables(tables) {
  const out = {};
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

function normalizeClasses(classes) {
  const out = {};
  for (const name of REQUIRED_CLASSES) out[name] = Number(classes?.[name]) || 0;
  for (const [name, count] of Object.entries(classes || {})) {
    if (!(name in out)) out[name] = Number(count) || 0;
  }
  return out;
}

function normalizeScan(scan, patternsVersion) {
  const out = { patterns_version: patternsVersion };
  for (const [key, value] of Object.entries(scan || {})) out[key] = value;
  if (!Number.isFinite(out.hits)) out.hits = 0;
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
}) {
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

export function writeManifest(path, manifest) {
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path, text, { mode: 0o600 });
  return text;
}
