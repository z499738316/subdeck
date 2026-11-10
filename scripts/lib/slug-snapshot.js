import {
  integrityReport,
  journalMode,
  openReadOnly,
  schemaHash,
  tableCounts,
} from './migration-util.js';
import { detectHiddenMirrorWarnings, planSlugMigration } from './slug-data.js';
import { buildReport } from './slug-report.js';
import { planTokens } from './token-plan.js';

/*
 * 迁移脚本的只读快照与报告构造；不写任何文件、不改 DB。
 */

export function readOnlySnapshot(dbPath) {
  const db = openReadOnly(dbPath);
  try {
    return {
      plan: planSlugMigration(db),
      tokenPlan: planTokens(db, { generate: false }),
      warnings: detectHiddenMirrorWarnings(db),
      counts: tableCounts(db),
      schema: schemaHash(db),
      integrity: integrityReport(db),
      journal: journalMode(db),
    };
  } finally {
    db.close();
  }
}

export function databaseInfo({ kind, shaBefore, shaAfter, snapshot }) {
  return {
    kind,
    sha256_before: shaBefore,
    sha256_after: shaAfter,
    schema_sha256: snapshot.schema,
    integrity: snapshot.integrity.integrity,
    foreign_keys: snapshot.integrity.foreign_keys,
    journal_mode: snapshot.journal,
  };
}

export function reportForApply({ kind, shaBefore, snapshot, plan, tokens, gitHead }) {
  // 事务内先写完整映射（sha256_after 留空），提交后只补哈希并原子改名。
  return buildReport({
    mode: 'apply',
    database: databaseInfo({ kind, shaBefore, shaAfter: '', snapshot }),
    entries: plan.entries,
    tokenPlan: tokens,
    warnings: snapshot.warnings,
    gitHead,
    generatedAt: new Date().toISOString(),
  });
}
