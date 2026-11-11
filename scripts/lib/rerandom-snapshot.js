import { integrityReport, openReadOnly, schemaHash, tableCounts } from './migration-util.js';
import { readRerandomMarker } from './rerandom-marker.js';
import { planRerandomFromSource, readRerandomSource } from './rerandom-plan.js';
import { planToolScope } from './rerandom-tool-scope.js';

/*
 * 只读快照：marker、全量重随机计划、tool_scope 重写计划、schema/行数/
 * 完整性、journal mode。调用方必须在读取前后校验主库与 WAL/SHM 未变化。
 */

export function readRerandomSnapshot(dbPath) {
  const db = openReadOnly(dbPath);
  try {
    const source = readRerandomSource(db);
    const plan = planRerandomFromSource(source);
    return {
      marker: readRerandomMarker(db),
      source,
      plan,
      toolScope: planToolScope(db, plan),
      counts: tableCounts(db),
      schema: schemaHash(db),
      integrity: integrityReport(db),
      journal: String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || 'unknown'),
    };
  } finally {
    db.close();
  }
}
