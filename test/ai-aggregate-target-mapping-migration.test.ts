import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

/*
 * 迁移 014（ai_target_mappings）：存量 AI 聚合 config.targets 无 mapping 的目标
 * 按模型行 mappings 逐个展开（AC-09）。用临时目录内存/文件库直接建最小表结构，
 * 不触碰仓库 data/，用后清理。
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION_SQL = fs.readFileSync(
  path.join(REPO_ROOT, 'src', 'platform', 'migrations', 'sql', '014_ai_target_mappings.sql'),
  'utf8',
);

function makeTempDir(t: TestContext, prefix = 'subdeck-mig014-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setupDb(db: Database): void {
  db.exec(`
    CREATE TABLE aggregates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL, name TEXT NOT NULL,
      collection TEXT NOT NULL DEFAULT '', rule_ids TEXT NOT NULL DEFAULT '[]',
      rule_policies TEXT NOT NULL DEFAULT '{}', options TEXT NOT NULL DEFAULT '{}',
      access_token TEXT, enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'substore', config TEXT NOT NULL DEFAULT '{}',
      hidden INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE resources (
      id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT, name TEXT,
      kind TEXT NOT NULL DEFAULT 'substore',
      ai_model TEXT NOT NULL DEFAULT '',
      ai_model_type TEXT NOT NULL DEFAULT '',
      ai_models TEXT NOT NULL DEFAULT '[]'
    );
  `);
}

/** 按真实 schema 插入 AI 资源：models 为模型行数组（resources.ai_models）。 */
function insertResource(
  db: Database,
  id: number,
  {
    models,
    model = '',
    modelType = 'chat',
  }: { models?: unknown[]; model?: string; modelType?: string },
): void {
  db.prepare(
    "INSERT INTO resources (id, slug, name, kind, ai_model, ai_model_type, ai_models) VALUES (?, ?, ?, 'ai_model', ?, ?, ?)",
  ).run(id, `r${id}`, `资源${id}`, model, modelType, JSON.stringify(models || []));
}

function insertAggregate(db: Database, id: number, config: unknown, kind = 'ai'): void {
  db.prepare(
    'INSERT INTO aggregates (id, slug, name, collection, kind, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    `agg-${id}`,
    `聚合${id}`,
    '',
    kind,
    JSON.stringify(config),
    '2026-01-01T00:00:00Z',
    '2026-01-01T00:00:00Z',
  );
}

function readTargets(
  db: Database,
  id: number,
): { config: Record<string, unknown>; targets: Record<string, unknown>[] } {
  const row = db.prepare('SELECT config FROM aggregates WHERE id = ?').get(id) as {
    config: string;
  };
  const config = JSON.parse(row.config) as Record<string, unknown>;
  return { config, targets: config.targets as Record<string, unknown>[] };
}

function slim(target: Record<string, unknown>) {
  return {
    resourceId: target.resourceId,
    model: target.model,
    type: target.type,
    mapping: target.mapping,
    priority: target.priority,
    weight: target.weight,
  };
}

test('迁移 014：多 mapping 行展开两条、相邻占原位，priority/weight 复制', (t) => {
  const dir = makeTempDir(t);
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    setupDb(db);
    insertResource(db, 373, {
      model: 'deepseek-v4.1-flash',
      models: [
        {
          model: 'deepseek-v4.1-flash',
          mappings: ['deepseek-flash', 'deepseek-v4.1-flash'],
          type: 'chat',
          enabled: true,
        },
      ],
    });
    insertAggregate(db, 1, {
      mode: 'regular',
      targets: [
        { resourceId: 373, model: 'deepseek-v4.1-flash', type: 'chat', priority: 10, weight: 10 },
      ],
      budget: { limit: 5 },
      modelIds: [373],
    });
    db.exec(MIGRATION_SQL);
    const { config, targets } = readTargets(db, 1);
    assert.equal(targets.length, 2);
    assert.deepEqual(targets.map(slim), [
      {
        resourceId: 373,
        model: 'deepseek-v4.1-flash',
        type: 'chat',
        mapping: 'deepseek-flash',
        priority: 10,
        weight: 10,
      },
      {
        resourceId: 373,
        model: 'deepseek-v4.1-flash',
        type: 'chat',
        mapping: 'deepseek-v4.1-flash',
        priority: 10,
        weight: 10,
      },
    ]);
    // mode/budget/旧键不变
    assert.deepEqual(config.mode, 'regular');
    assert.deepEqual(config.budget, { limit: 5 });
    assert.deepEqual(config.modelIds, [373]);
    const updatedRow = db.prepare('SELECT updated_at FROM aggregates WHERE id = 1').get() as {
      updated_at: string;
    };
    assert.equal(updatedRow.updated_at, '2026-01-01T00:00:00Z');
  } finally {
    db.close();
  }
});

test('迁移 014：单 mapping 补齐、行缺 mappings 回退 [model]、顺序不变', (t) => {
  const dir = makeTempDir(t);
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    setupDb(db);
    insertResource(db, 9, {
      models: [
        { model: 'mock-chat-2', mappings: ['secondary-chat'], type: 'chat', enabled: true },
        { model: 'no-mapping-row', type: 'embedding', enabled: true },
      ],
    });
    insertAggregate(db, 2, {
      mode: 'regular',
      targets: [
        { resourceId: 9, model: 'mock-chat-2', type: 'chat', priority: 20, weight: 5 },
        { resourceId: 9, model: 'no-mapping-row', type: 'embedding', priority: 1, weight: 2 },
      ],
    });
    // ai_models 空数组 → 读取路径回退 ai_model 单行（mappings=[ai_model]）。
    insertResource(db, 10, { model: 'legacy-only-model', models: [] });
    insertAggregate(db, 22, {
      mode: 'regular',
      targets: [
        { resourceId: 10, model: 'legacy-only-model', type: 'chat', priority: 6, weight: 7 },
      ],
    });
    db.exec(MIGRATION_SQL);
    const { targets } = readTargets(db, 2);
    assert.equal(targets.length, 2);
    assert.deepEqual(
      targets.map((target) => target.mapping),
      ['secondary-chat', 'no-mapping-row'],
    );
    assert.deepEqual([targets[0].priority, targets[0].weight], [20, 5]);
    assert.deepEqual([targets[1].priority, targets[1].weight], [1, 2]);
    const fallback = readTargets(db, 22).targets;
    assert.deepEqual(
      fallback.map((target) => target.mapping),
      ['legacy-only-model'],
    );
    assert.deepEqual([fallback[0].priority, fallback[0].weight], [6, 7]);
  } finally {
    db.close();
  }
});

test('迁移 014：行缺失与 ambiguous 目标原样保留（迁移后判失效）', (t) => {
  const dir = makeTempDir(t);
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    setupDb(db);
    insertResource(db, 77, {
      models: [
        { model: 'dup-model', mappings: ['dup-one'], type: 'chat', enabled: true },
        { model: 'dup-model', mappings: ['dup-two'], type: 'chat', enabled: true },
      ],
    });
    insertAggregate(db, 3, {
      mode: 'primary_backup',
      targets: [
        { resourceId: 999, model: 'ghost', type: 'chat', priority: 4, weight: 4 },
        { resourceId: 77, model: 'dup-model', type: 'chat', priority: 5, weight: 5 },
        {
          resourceId: 77,
          model: 'dup-model',
          type: 'chat',
          mapping: 'dup-two',
          priority: 6,
          weight: 6,
        },
      ],
    });
    db.exec(MIGRATION_SQL);
    const { targets } = readTargets(db, 3);
    assert.equal(targets.length, 3);
    assert.deepEqual(targets[0], {
      resourceId: 999,
      model: 'ghost',
      type: 'chat',
      priority: 4,
      weight: 4,
    });
    assert.deepEqual(targets[1], {
      resourceId: 77,
      model: 'dup-model',
      type: 'chat',
      priority: 5,
      weight: 5,
    });
    assert.deepEqual(targets[2], {
      resourceId: 77,
      model: 'dup-model',
      type: 'chat',
      mapping: 'dup-two',
      priority: 6,
      weight: 6,
    });
  } finally {
    db.close();
  }
});

test('迁移 014：幂等、非 AI 聚合与坏 config 不动、已有 mapping 不重复展开', (t) => {
  const dir = makeTempDir(t);
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    setupDb(db);
    insertResource(db, 5, {
      models: [{ model: 'm-1', mappings: ['n-1', 'n-2'], type: 'chat', enabled: true }],
    });
    insertAggregate(db, 4, {
      mode: 'regular',
      targets: [{ resourceId: 5, model: 'm-1', type: 'chat', priority: 10, weight: 10 }],
    });
    insertAggregate(db, 5, { mode: 'regular' });
    insertAggregate(db, 6, {
      mode: 'regular',
      targets: [
        { resourceId: 5, model: 'm-1', type: 'chat', mapping: 'n-1', priority: 7, weight: 8 },
      ],
    });
    db.prepare(
      "INSERT INTO aggregates (id, slug, name, collection, kind, config, created_at, updated_at) VALUES (7, 'rules', 'R', '', 'rules', ?, ?, ?)",
    ).run('{"ruleType":"proxy"}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    db.prepare(
      "INSERT INTO aggregates (id, slug, name, collection, kind, config, created_at, updated_at) VALUES (8, 'broken', 'B', '', 'ai', 'not-json', ?, ?)",
    ).run('2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    db.exec(MIGRATION_SQL);
    const first = db.prepare('SELECT config FROM aggregates WHERE id = 4').get() as {
      config: string;
    };
    assert.equal(readTargets(db, 4).targets.length, 2);
    // 二次执行零变化
    db.exec(MIGRATION_SQL);
    const second = db.prepare('SELECT config FROM aggregates WHERE id = 4').get() as {
      config: string;
    };
    assert.equal(first.config, second.config);
    // 非 AI / 坏 config 不动
    assert.equal(
      (db.prepare('SELECT config FROM aggregates WHERE id = 7').get() as { config: string }).config,
      '{"ruleType":"proxy"}',
    );
    assert.equal(
      (db.prepare('SELECT config FROM aggregates WHERE id = 8').get() as { config: string }).config,
      'not-json',
    );
    // 已有 mapping 的目标原样保留
    assert.deepEqual(readTargets(db, 6).targets, [
      { resourceId: 5, model: 'm-1', type: 'chat', mapping: 'n-1', priority: 7, weight: 8 },
    ]);
  } finally {
    db.close();
  }
});

test('迁移 014：upstream 优先的行模型名匹配口径与读取路径一致', (t) => {
  const dir = makeTempDir(t);
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    setupDb(db);
    insertResource(db, 11, {
      modelType: 'chat',
      models: [
        {
          upstream: 'up-alias',
          model: 'logic-name',
          mappings: ['alias-one', 'alias-two'],
          type: 'chat',
          enabled: true,
        },
      ],
    });
    insertAggregate(db, 9, {
      mode: 'regular',
      targets: [{ resourceId: 11, model: 'up-alias', type: 'chat', priority: 2, weight: 3 }],
    });
    db.exec(MIGRATION_SQL);
    const { targets } = readTargets(db, 9);
    assert.deepEqual(
      targets.map((target) => target.mapping),
      ['alias-one', 'alias-two'],
    );
    assert.deepEqual([targets[0].priority, targets[0].weight], [2, 3]);
    assert.deepEqual([targets[1].priority, targets[1].weight], [2, 3]);
  } finally {
    db.close();
  }
});
