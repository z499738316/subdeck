/* 结构基线（.quality/structure-baseline.json）：单一事实来源一致性 + 漂移检测。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectStructureBaseline,
  diffStructureBaseline,
  readStructureBaseline,
  REPO_ROOT,
} from '../scripts/lib/structure-baseline.ts';

test('仓库结构基线：.quality/structure-baseline.json 与当前代码结构一致（npm run baseline:check）', () => {
  const stored = readStructureBaseline(REPO_ROOT);
  const current = collectStructureBaseline(REPO_ROOT);
  const diffs = diffStructureBaseline(stored, current);
  assert.deepEqual(
    diffs,
    [],
    `结构基线漂移：请运行 npm run baseline:sync 并核对差异：${JSON.stringify(diffs.slice(0, 5))}`,
  );
  assert.equal(stored.version, 1);
  assert.ok(stored.migrations.count > 0);
  assert.ok(stored.tables.fullChainCount > 0);
  assert.ok(stored.routes.openapiOperations > 0);
});

test('结构基线漂移检测：字段变化给出逐项差异与前后值', () => {
  const base = readStructureBaseline(REPO_ROOT);
  const mutated = structuredClone(base);
  mutated.migrations.count += 1;
  const subset = mutated.routes.subsets.b3c;
  assert.ok(subset);
  subset.operations += 1;
  const diffs = diffStructureBaseline(base, mutated);
  assert.deepEqual(diffs.map((item) => item.key).sort(), [
    'migrations.count',
    'routes.subsets.b3c.operations',
  ]);
  const migrationDiff = diffs.find((item) => item.key === 'migrations.count');
  assert.equal(migrationDiff?.before, base.migrations.count);
  assert.equal(migrationDiff?.after, base.migrations.count + 1);
});
