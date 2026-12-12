// 安全复审第二轮 R1-R6：整值脱敏、残留 token、数字/query/id 策略与严格哨兵。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.mjs';
import { mapName } from '../tools/fixture/deterministic.mjs';
import { sanitizeJsonValue } from '../tools/fixture/json-sanitize.mjs';
import { residualTokens } from '../tools/fixture/mask-raw-content.mjs';
import { addScanHits, emptyScan, scanTextValues } from '../tools/fixture/scan.mjs';
import { isStrictSentinel } from '../tools/fixture/sentinel.mjs';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;
type FakeCtx = {
  classes: Record<string, number>;
  bumpClass(name: string): void;
  notes: string[];
  note(table: string, message: string): void;
  allowedClears: Record<string, number>;
  allowedClear(key: string): void;
  consistency: { mapKnownName(value: unknown, seed: string): string };
};

let ctx: SyntheticSource;

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => ctx?.cleanup());

function copySource(name: string) {
  const target = path.join(ctx.root, `${name}.db`);
  fs.copyFileSync(ctx.source, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function fakeCtx(): FakeCtx {
  return {
    classes: {},
    bumpClass(name) {
      this.classes[name] = (this.classes[name] || 0) + 1;
    },
    notes: [],
    note(table, message) {
      this.notes.push(`${table}:${message}`);
    },
    allowedClears: {},
    allowedClear(key) {
      this.allowedClears[key] = (this.allowedClears[key] || 0) + 1;
    },
    consistency: { mapKnownName: (value, seed) => mapName(seed, String(value).length) },
  };
}

function open(dbPath: string, options: { readOnly?: boolean } = {}) {
  return new Database(dbPath, options);
}

function insertAiAggregate(db: Database) {
  db.prepare(
    'INSERT INTO aggregates (slug, name, kind, collection, config, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
  ).run(
    'rework-ai',
    'rework-ai',
    'ai',
    '',
    JSON.stringify({ modelIds: [12, 13], modelWeights: { 12: 10 } }),
    '2026-11-01T00:00:00.000Z',
    '2026-11-01T00:00:00.000Z',
  );
}

function insertRawContent(db: Database, content: string) {
  db.prepare("UPDATE resources SET kind = 'raw', content = ? WHERE id = 1").run(content);
}

test('R1 多词裸值整行脱敏：英文名/多词密码/fixture 子串名均无残留', () => {
  const source = copySource('r1-multi-word');
  const db = open(source);
  insertRawContent(
    db,
    [
      'name: Alice Smith',
      'password: correct horse battery staple',
      'name: Alice#Smith',
      'name: Zhang Wei',
      'name: MyFixtureNode',
      'mode: rule',
    ].join('\n'),
  );
  db.close();
  const out = path.join(ctx.root, 'r1-multi-word-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const content = (
      output.prepare('SELECT content FROM resources WHERE id = 1').get() as { content: string }
    ).content;
    for (const token of [
      'Alice',
      'Smith',
      'correct',
      'horse',
      'battery',
      'staple',
      'Zhang',
      'Wei',
      'MyFixtureNode',
      'fixture_tool',
    ]) {
      assert.ok(!content.includes(token), `content 仍含 ${token}`);
    }
    const lines = content.split('\n').filter(Boolean);
    for (const line of lines) {
      assert.match(
        line,
        /^(?:mode: rule|name: (?:Fixture-|fixture-)|password: (?:Fixture-|fixture-))/,
      );
    }
  } finally {
    output.close();
  }
});

test('R1/T1 未知 YAML 结构键名（含嵌套容器）同样映射，不保留私名键', () => {
  const source = copySource('r1-structural-key');
  const db = open(source);
  insertRawContent(
    db,
    ['aliceName: valueOne', 'nested:', '  innerKey: valueTwo', 'mode: rule'].join('\n'),
  );
  db.close();
  const out = path.join(ctx.root, 'r1-structural-key-out');
  generateFixture({ source, out, quiet: true, logger: () => {} });
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const content = (
      output.prepare('SELECT content FROM resources WHERE id = 1').get() as { content: string }
    ).content;
    for (const token of ['aliceName', 'innerKey', 'valueOne', 'valueTwo']) {
      assert.ok(!content.includes(token), `content 仍含 ${token}`);
    }
    const lines = content.split('\n').filter(Boolean);
    assert.equal(lines.length, 4);
    for (const line of lines) {
      if (line.trim() === 'mode: rule') continue;
      assert.match(line.trim(), /^Fixture-[0-9a-f]{8}(?::|: |: Fixture-)/);
    }
  } finally {
    output.close();
  }
});

test('R1 残留 token 判定区分严格哨兵/结构键/安全枚举', () => {
  assert.ok(residualTokens('name: Alice Smith').includes('Smith'));
  assert.ok(residualTokens('password: correct horse battery staple').includes('staple'));
  assert.ok(residualTokens('name: Alice#Smith').includes('Smith'));
  assert.ok(residualTokens('name: MyFixtureNode').includes('MyFixtureNode'));
  assert.deepEqual(residualTokens('password: fixture-secret-abc'), []);
  assert.deepEqual(residualTokens('name: Fixture-1234abcd'), []);
  assert.deepEqual(residualTokens('DOMAIN-SUFFIX,example.test,PROXY'), []);
  assert.deepEqual(residualTokens('mode: rule'), []);
});

test('R2/C2 ai 聚合的 modelIds/modelWeights 数字参与等值检查但不误报', () => {
  const source = copySource('r2-ai-config');
  const db = open(source);
  insertAiAggregate(db);
  insertRawContent(db, 'name: Alice Smith\npassword: correct horse battery staple');
  db.close();
  const out = path.join(ctx.root, 'r2-ai-config-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.manifest.masking.sensitive_equality_hits, 0);
  assert.equal(generated.manifest.scan.sensitive_equality_hits, 0);
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const config = JSON.parse(
      (
        output.prepare("SELECT config FROM aggregates WHERE kind = 'ai'").get() as {
          config?: string;
        }
      )?.config || '{}',
    );
    assert.deepEqual(config.modelIds, [12, 13]);
    assert.deepEqual(config.modelWeights, { 12: 10 });
  } finally {
    output.close();
  }
});

test('R2/T3 自定义模型名不进入输出，公开模型名保留', () => {
  const source = copySource('r2-model-name');
  const db = open(source);
  db.prepare('UPDATE resources SET ai_type_config = ? WHERE id = 1').run(
    JSON.stringify({ model: 'private-model-name', nested: { model: 'gpt-4.1' } }),
  );
  db.close();
  const out = path.join(ctx.root, 'r2-model-name-out');
  generateFixture({ source, out, quiet: true, logger: () => {} });
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const config = JSON.parse(
      (
        output.prepare('SELECT ai_type_config FROM resources WHERE id = 1').get() as {
          ai_type_config: string;
        }
      ).ai_type_config,
    );
    assert.match(config.model, /^Fixture-[0-9a-f]{8}/);
    assert.equal(config.nested.model, 'gpt-4.1');
    assert.ok(!JSON.stringify(config).includes('private-model-name'));
  } finally {
    output.close();
  }
});

test('R3 query 及同类字段非对象一律 fail-closed 为 {} 并计数', () => {
  const ctxLocal = fakeCtx();
  const output = sanitizeJsonValue(
    { query: 'token=ABC', queryParams: [1], searchParams: { keep: 'value' } },
    'seed',
    ctxLocal,
    '',
  );
  assert.deepEqual(output.query, {});
  assert.deepEqual(output.queryParams, {});
  assert.deepEqual(output.searchParams, {});
  assert.equal(ctxLocal.classes.json_query_non_object, 2);
  assert.equal(ctxLocal.allowedClears['json.query'], 2);
  assert.ok(ctxLocal.notes.some((note) => note.includes('query 非对象')));
});

test('R4 未知键数字清零，布尔/null 与显式结构数字保留', () => {
  const ctxLocal = fakeCtx();
  const output = sanitizeJsonValue(
    { unknown: 42, port: 8080, id: 7, ids: [1, 2], enabled: true, missing: null },
    'seed',
    ctxLocal,
    '',
  );
  assert.equal(output.unknown, 0);
  assert.equal(output.port, 8080);
  assert.equal(output.id, 7);
  assert.deepEqual(output.ids, [1, 2]);
  assert.equal(output.enabled, true);
  assert.equal(output.missing, null);
  assert.equal(ctxLocal.classes.json_unknown_number, 1);
  assert.equal(ctxLocal.allowedClears['json.unknown_number'], 1);
});

test('R5 id/ids 只保留数字或严格哨兵，字符串形状映射并计数', () => {
  const ctxLocal = fakeCtx();
  const output = sanitizeJsonValue(
    { id: 'abc', ids: ['abc', 5, true], nextId: 'unknown-string' },
    'seed',
    ctxLocal,
    '',
  );
  assert.match(output.id, /^Fixture-/);
  assert.match(output.ids[0], /^Fixture-/);
  assert.equal(output.ids[1], 5);
  assert.equal(output.ids[2], true);
  assert.match(output.nextId, /^Fixture-/);
  assert.equal(ctxLocal.classes.json_id_non_numeric, 2);
  assert.equal(ctxLocal.allowedClears['json.id'], 1);
  assert.equal(ctxLocal.allowedClears['json.ids'], 1);
});

test('R6 严格哨兵只认固定形状，含 fixture 子串的普通值继续脱敏/扫描', () => {
  for (const value of [
    'Fixture-1234abcd',
    'fixture-secret-abc',
    'fixture-command',
    'fixture-header-value',
    `sdtest_${'a'.repeat(16)}`,
    `sdk_${'a'.repeat(8)}`,
    `sdk_${'a'.repeat(8)}_${'b'.repeat(16)}`,
    'sk-fixture-token-0123456789abcdef',
    'SubDeckFixture/1.0',
    `tool-${'a'.repeat(10)}`,
  ]) {
    assert.equal(isStrictSentinel(value), true, value);
  }
  for (const value of [
    'MyFixtureNode',
    'fixture_tool',
    'fixture-realname',
    'fixture-readonly',
    'Fixture-xyz',
    'Alice#Smith',
    `tool-${'a'.repeat(10)}-`,
    'sdtest_short',
    'sk-fixture-token-0123456789abcde',
    'sk-fixture-token-0123456789abcdefx',
    'sk-fixture-0123456789abcdef',
  ]) {
    assert.equal(isStrictSentinel(value), false, value);
  }
  const scan = emptyScan();
  scanTextValues('name: MyFixtureNode\npassword: fixture_tool', scan, { structured: true });
  addScanHits(scan);
  assert.equal(scan.structured_private_name, 1);
  assert.equal(scan.structured_secret, 1);
  assert.ok(scan.hits >= 2);
});
