// P2-DATA 第八轮安全返修（RP-12b）：公开模型名精确白名单，脱敏/C1/等值三处同口径。
// 只使用合成库和合成值，不读取任何真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { auditFixture, EXIT_AUDIT, EXIT_OK } from '../tools/fixture-audit.ts';
import {
  MASKING_RULES_VERSION,
  SCAN_PATTERNS_VERSION,
  TOOL_VERSION,
} from '../tools/fixture/constants.ts';
import {
  PUBLIC_MODEL_NAMES,
  isPublicModelName,
  mapModelName,
} from '../tools/fixture/deterministic.ts';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
} from '../tools/fixture/sensitive-equality.ts';
import { fileDigest } from '../tools/fixture/manifest.ts';

const DEPS = { gitIgnored: () => 0, gitStatusShort: () => '', listToolTmpDirs: (): string[] => [] };
const PUBLIC_MODEL = 'gpt-4o';
const PUBLIC_MODEL_DOTTED = 'gpt-4.1';
const PRIVATE_MODEL = 'gpt-Alice-private';
const PRODUCT_MODEL_ALLOWLIST = [
  'claude-sonnet-5',
  'claude-sonnet-5-5',
  'deepseek-chat',
  'gpt-4.1',
  'gpt-4o',
  'gpt-image-1',
  'moonshot-v1-8k',
  'qwen3-tts-flash',
];
const NOT_PRODUCT_DOCUMENTED = ['o1', 'o3', 'qwen-max', 'llama-3.1-70b-instruct'];
const PRIVATE_PREFIX_VARIANTS = [
  'gpt-Alice-private',
  'qwen-Alice',
  'o1-Alice',
  'llama-Alice',
  'gpt-4o-Alice',
  'GPT-ALICE-PRIVATE',
  'Qwen-Alice',
  'O1-Alice',
  'Llama-Alice',
  'GPT-4O-ALICE',
  'gpt-4o-private',
  'gpt-4o:private',
  'openai/gpt-4o',
  'gpt-4o private',
  'gpt-4o\tprivate',
  '',
  '   ',
  'x'.repeat(256),
  '私有模型',
  'private-model-name',
  'model-tier-a',
];

type Generated = ReturnType<typeof generateFixture>;
type SettingsValuesCheck = {
  ok: boolean;
  values_checked: number;
  violations: Array<{ key?: string; category?: string }>;
};

function openDb(dir: string, options: { readOnly?: boolean } = {}) {
  return new Database(path.join(dir, 'subdeck.db'), options);
}

function copyOut(root: string, sourceOut: string, label: string) {
  const dir = path.join(root, label);
  fs.cpSync(sourceOut, dir, { recursive: true });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function refreshDbDigest(dir: string) {
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const digest = fileDigest(path.join(dir, 'subdeck.db'));
  manifest.output.db.sha256 = digest.sha256;
  manifest.output.db.bytes = digest.bytes;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.chmodSync(manifestPath, 0o600);
}

function auditAt(dir: string) {
  return auditFixture({
    dbPath: path.join(dir, 'subdeck.db'),
    manifestPath: path.join(dir, 'manifest.json'),
    outDir: dir,
    deps: DEPS,
  });
}

function setSetting(db: Database, key: string, value: string) {
  db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(value, key);
}

function setResourceModel(db: Database, value: string) {
  db.prepare('UPDATE resources SET ai_model = ? WHERE id = 1').run(value);
}

function readSettingModel(outDir: string) {
  const db = openDb(outDir, { readOnly: true });
  try {
    return (
      db.prepare("SELECT value FROM settings WHERE key = 'ai_model'").get() as { value: string }
    ).value;
  } finally {
    db.close();
  }
}

function readResourceModel(outDir: string) {
  const db = openDb(outDir, { readOnly: true });
  try {
    return (db.prepare('SELECT ai_model FROM resources WHERE id = 1').get() as { ai_model: string })
      .ai_model;
  } finally {
    db.close();
  }
}

let shared: ReturnType<typeof buildIntegration> | null = null;
async function integration() {
  if (!shared) shared = buildIntegration();
  return shared;
}

async function buildIntegration() {
  const ctx = await createSyntheticSource();
  const publicSource = path.join(ctx.root, 'r8-public-source.db');
  const privateSource = path.join(ctx.root, 'r8-private-source.db');
  fs.copyFileSync(ctx.source, publicSource);
  fs.copyFileSync(ctx.source, privateSource);

  const publicDb = new Database(publicSource);
  publicDb
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_model', ?)")
    .run(PUBLIC_MODEL);
  setResourceModel(publicDb, PUBLIC_MODEL_DOTTED);
  publicDb.close();

  const privateDb = new Database(privateSource);
  privateDb
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_model', ?)")
    .run(PRIVATE_MODEL);
  setResourceModel(privateDb, PRIVATE_MODEL);
  privateDb.close();

  const publicOut = path.join(ctx.root, 'r8-public-out');
  const privateOut = path.join(ctx.root, 'r8-private-out');
  const publicGenerated = generateFixture({
    source: publicSource,
    out: publicOut,
    quiet: true,
    logger: () => {},
  });
  const privateGenerated = generateFixture({
    source: privateSource,
    out: privateOut,
    quiet: true,
    logger: () => {},
  });
  return {
    ctx,
    publicSource,
    privateSource,
    publicOut,
    privateOut,
    publicGenerated,
    privateGenerated,
  };
}

function assertUnitMatrix() {
  assert.ok(Object.isFrozen(PUBLIC_MODEL_NAMES));
  assert.deepEqual([...PUBLIC_MODEL_NAMES], PRODUCT_MODEL_ALLOWLIST);
  assert.equal(new Set(PUBLIC_MODEL_NAMES).size, PUBLIC_MODEL_NAMES.length);
  for (const name of PUBLIC_MODEL_NAMES) {
    assert.equal(name, name.trim().toLowerCase());
    assert.equal(isPublicModelName(name), true, `${name} 应命中白名单`);
    assert.equal(isPublicModelName(name.toUpperCase()), true, `${name} 大写应归一命中`);
    assert.equal(isPublicModelName(` ${name} `), true, `${name} 前后空白应归一命中`);
  }
  for (const name of PRIVATE_PREFIX_VARIANTS) {
    assert.equal(isPublicModelName(name), false, `${JSON.stringify(name)} 不应命中白名单`);
  }
  for (const name of NOT_PRODUCT_DOCUMENTED) {
    assert.equal(isPublicModelName(name), false, `${name} 未在产品文档/界面展示，不收录`);
  }
  assert.equal(isPublicModelName('claude-3-5-sonnet'), false, '未收录的公开模型名仍按私有名处理');
  assert.equal(mapModelName(PUBLIC_MODEL, 'r8-public'), PUBLIC_MODEL);
  const masked = mapModelName(PRIVATE_MODEL, 'r8-private');
  assert.match(masked, /^Fixture-[0-9a-f]{8}/);
  assert.ok(!masked.includes('Alice'));
}

function assertGenerationReports(publicGenerated: Generated, privateGenerated: Generated) {
  for (const generated of [publicGenerated, privateGenerated]) {
    assert.equal(generated.report.scan.hits, 0);
    assert.equal(generated.report.sensitive_equality_hits, 0);
    assert.equal(generated.manifest.tool.version, TOOL_VERSION);
    assert.equal(generated.manifest.tool.masking_rules_version, MASKING_RULES_VERSION);
    assert.equal(generated.manifest.scan.patterns_version, SCAN_PATTERNS_VERSION);
  }
}

function assertMaskedModels(publicOut: string, privateOut: string) {
  assert.equal(readSettingModel(publicOut), PUBLIC_MODEL);
  assert.equal(readResourceModel(publicOut), PUBLIC_MODEL_DOTTED);
  const privateSettings = readSettingModel(privateOut);
  const privateResource = readResourceModel(privateOut);
  assert.match(privateSettings, /^Fixture-[0-9a-f]{8}/);
  assert.match(privateResource, /^Fixture-[0-9a-f]{8}/);
  assert.ok(!JSON.stringify([privateSettings, privateResource]).includes('Alice'));
}

function assertC1Accepts(publicOut: string, privateOut: string) {
  for (const dir of [publicOut, privateOut]) {
    const report = auditAt(dir);
    assert.equal(report.exit_code, EXIT_OK);
    assert.equal((report.checks as Record<string, SettingsValuesCheck>).settings_values.ok, true);
    assert.equal(
      (report.checks as Record<string, SettingsValuesCheck>).settings_values.values_checked,
      1,
    );
  }
}

function assertC1BlocksTampered(root: string, publicOut: string) {
  const tampered = copyOut(root, publicOut, 'r8-c1-tampered');
  const tamperedDb = openDb(tampered);
  try {
    setSetting(tamperedDb, 'ai_model', PRIVATE_MODEL);
  } finally {
    tamperedDb.close();
  }
  refreshDbDigest(tampered);
  const report = auditAt(tampered);
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.equal((report.checks as Record<string, SettingsValuesCheck>).settings_values.ok, false);
  const violations = (report.checks as Record<string, SettingsValuesCheck>).settings_values
    .violations;
  assert.ok(violations.some((item) => item.key === 'ai_model'));
  assert.ok(violations.some((item) => item.category === 'setting_model_name'));
  const serialized = JSON.stringify(report);
  for (const leaked of ['Alice', PRIVATE_MODEL]) {
    assert.ok(!serialized.includes(leaked), `C1 输出残留：${leaked}`);
  }
}

function assertPublicEquality(publicSource: string, publicOut: string) {
  const sourceDb = new Database(publicSource, { readOnly: true });
  const outputDb = openDb(publicOut, { readOnly: true });
  try {
    const tokens = collectSensitiveSourceTokens(sourceDb);
    assert.equal(tokens.exact.has(PUBLIC_MODEL), false);
    assert.equal(tokens.exact.has(PUBLIC_MODEL_DOTTED), false);
    assert.equal(countSensitiveEquality(sourceDb, outputDb).hits, 0);
  } finally {
    sourceDb.close();
    outputDb.close();
  }
}

function assertPrivateEqualityPrivacy(root: string, privateSource: string, privateOut: string) {
  const sourceDb = new Database(privateSource, { readOnly: true });
  const tokens = collectSensitiveSourceTokens(sourceDb);
  sourceDb.close();
  assert.equal(tokens.exact.has(PRIVATE_MODEL), true);

  const bad = copyOut(root, privateOut, 'r8-equality-private');
  const badDb = openDb(bad);
  try {
    setSetting(badDb, 'ai_model', PRIVATE_MODEL);
    setResourceModel(badDb, PRIVATE_MODEL);
  } finally {
    badDb.close();
  }
  const badSourceDb = new Database(privateSource, { readOnly: true });
  const badOutputDb = openDb(bad, { readOnly: true });
  try {
    const report = countSensitiveEquality(badSourceDb, badOutputDb);
    assert.ok(report.hits > 0);
    assert.ok(
      report.columns.some((item) => item.table === 'settings' && item.column === 'value'),
      '私有模型名应在 settings.value 命中',
    );
    assert.ok(
      report.columns.some((item) => item.table === 'resources' && item.column === 'ai_model'),
      '私有模型名应在 resources.ai_model 命中',
    );
  } finally {
    badSourceDb.close();
    badOutputDb.close();
  }
}

test.after(async () => {
  if (shared) {
    const resolved = await shared;
    resolved.ctx.cleanup();
  }
});

test('R8-A 公开模型名精确白名单；公开前缀 + 私有后缀/大小写变体/自由文本全部拒绝', () => {
  assertUnitMatrix();
});

test('R8-B 脱敏/C1/等值三处同口径：精确公开名保留，私有后缀映射且可阻断', async () => {
  const {
    ctx,
    publicSource,
    privateSource,
    publicOut,
    privateOut,
    publicGenerated,
    privateGenerated,
  } = await integration();
  assertGenerationReports(publicGenerated, privateGenerated);
  assertMaskedModels(publicOut, privateOut);
  assertC1Accepts(publicOut, privateOut);
  assertC1BlocksTampered(ctx.root, publicOut);
  assertPublicEquality(publicSource, publicOut);
  assertPrivateEqualityPrivacy(ctx.root, privateSource, privateOut);
});
