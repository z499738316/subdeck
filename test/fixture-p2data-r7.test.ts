// P2-DATA 第七轮安全返修：JSON 自由文本整值映射、settings 用户标签/模型名脱敏、
// content_type 公共 MIME 白名单、C1 settings 值审计与 manifest 版本绑定。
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
  PUBLIC_MIME_TYPES,
  isCanonicalContentType,
  normalizeContentType,
} from '../tools/fixture/content-type.ts';
import { sanitizeJsonValue } from '../tools/fixture/json-sanitize.ts';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
} from '../tools/fixture/sensitive-equality.ts';
import { fileDigest } from '../tools/fixture/manifest.ts';

type ClientLabel = { family: string; label: string; confirmed: boolean };
type Manifest = {
  output: { db: { sha256: string; bytes: number } };
  tool: { version: string; masking_rules_version: string };
  scan: { patterns_version: string };
};
type DbOptions = { readOnly?: boolean };
type AuditChecks = {
  settings_values?: { ok: boolean; values_checked: number; violations: Array<{ key: string }> };
  manifest?: { fields: Record<string, boolean> };
};
type AuditChecksStrict = {
  settings_values: { ok: boolean; values_checked: number; violations: Array<{ key: string }> };
  manifest: { fields: Record<string, boolean> };
};
type AuditReport = {
  ok: boolean;
  exit_code: number;
  checks?: AuditChecks;
  violations: unknown[];
  unknown_keys: Array<{ key: string }>;
};
type Integration = Awaited<ReturnType<typeof buildIntegration>>;

const DEPS = { gitIgnored: () => 0, gitStatusShort: () => '', listToolTmpDirs: (): string[] => [] };
const LABELS = [
  { family: 'mihomo', label: 'Alice 的 iPhone', confirmed: true },
  { family: 'browser', label: 'Bob Laptop', confirmed: false },
];
const AI_MODEL = 'private-model-Alice';
const VARIANTS = {
  wrapper: '{"msg":"Alice https://real.example.org/Path"}',
  nested: '{"data":{"msg":"Alice user@example.org"}}',
  mixed: '{"meta":{"note":"Alice 张三 https://real.example.org/Path"}}',
  array: '[{"msg":"Alice user@example.org"}]',
};
const PAPERS = {
  wrapper: '[{"entry":{"unknownKey":"Alice https://real.example.org/Path"}}]',
  nested: '[{"papers":[{"title":"Alice user@example.org","note":"张三"}]}]',
};
const CONTENT_TYPES = {
  nameMime: 'Alice/PrivateName',
  privateMime: 'application/x-secretword',
  dotMime: 'application/vnd.api+json',
  canonical: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  param: 'text/plain; name=Alice',
};
const LEAKS = [
  'Alice',
  'Bob',
  '张三',
  'iPhone',
  'Laptop',
  'private-model',
  'real.example.org',
  'example.org/Path',
  '/Path',
  'user@example.org',
  'PrivateName',
  'secretword',
  'vnd.api',
];

let shared: Promise<Integration> | null = null;
async function integration() {
  if (!shared) shared = buildIntegration();
  return shared;
}

async function buildIntegration() {
  const ctx = await createSyntheticSource();
  const source = path.join(ctx.root, 'r7-source.db');
  fs.copyFileSync(ctx.source, source);
  const db = new Database(source);
  const logIds: Record<string, number> = {};
  const insertLog = db.prepare(
    'INSERT INTO access_logs (created_at, kind, target_type, variant) VALUES (?,?,?,?)',
  );
  for (const [label, variant] of Object.entries(VARIANTS)) {
    logIds[label] = Number(
      insertLog.run('2026-11-01T00:00:00.000Z', 'subscription', 'resource', variant)
        .lastInsertRowid,
    );
  }
  db.prepare('UPDATE holiday_cache SET papers_json = ? WHERE year = 2026').run(PAPERS.wrapper);
  db.prepare(
    'INSERT INTO holiday_cache (year, source, fetched_at, checked_at, papers_json) VALUES (?,?,?,?,?)',
  ).run(2027, 'holiday-cn', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', PAPERS.nested);
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    'client_labels',
    JSON.stringify(LABELS),
  );
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
    'ai_model',
    AI_MODEL,
  );
  const checkIds: Record<string, number> = {};
  const insertCheck = db.prepare(
    'INSERT INTO subscription_checks (subscription_name, trigger, status, http_status, host, content_type, checked_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
  );
  for (const [label, contentType] of Object.entries(CONTENT_TYPES)) {
    checkIds[label] = Number(
      insertCheck.run(
        `PrivateSub-${label}`,
        'manual',
        'ok',
        200,
        `check-${label}.example.org`,
        contentType,
        '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z',
      ).lastInsertRowid,
    );
  }
  db.close();
  const out = path.join(ctx.root, 'r7-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  return { ctx, source, out, generated, logIds, checkIds };
}

test.after(async () => {
  if (shared) {
    const resolved = await shared;
    resolved.ctx.cleanup();
  }
});

function copyOut(root: string, sourceOut: string, label: string) {
  const dir = path.join(root, label);
  fs.cpSync(sourceOut, dir, { recursive: true });
  fs.chmodSync(dir, 0o700);
  return dir;
}

function openDb(dir: string, options: DbOptions = {}) {
  return new Database(path.join(dir, 'subdeck.db'), options);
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

function editManifest(dir: string, fn: (manifest: Manifest) => void) {
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  fn(manifest);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.chmodSync(manifestPath, 0o600);
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

function assertNoLeaks(text: unknown, label: string) {
  for (const leaked of LEAKS) {
    assert.ok(!String(text).includes(leaked), `${label} 残留：${leaked}`);
  }
}

// 工具侧 checks 声明为宽松 Record，实际由 assembleChecks 固定装配；按真实结构收窄。
function checksOf(report: AuditReport): AuditChecksStrict {
  const checks = report.checks;
  if (checks === undefined) throw new Error('审计报告缺少 checks');
  return checks as AuditChecksStrict;
}

test('R7-A JSON 包裹/嵌套/数组未知键混合文本整值映射，结构保持', async () => {
  const direct = sanitizeJsonValue(
    {
      msg: 'Alice https://real.example.org/Path',
      data: { msg: 'Alice user@example.org' },
      list: ['Alice 张三 https://real.example.org/Path'],
      mode: 'rule',
      count: 2,
    },
    'r7-json',
    {},
  );
  assert.match(direct.msg, /^Fixture-[0-9a-f]{8}/);
  assert.match(direct.data.msg, /^Fixture-[0-9a-f]{8}/);
  assert.equal(direct.list.length, 1);
  assert.match(direct.list[0], /^Fixture-[0-9a-f]{8}/);
  assert.equal(direct.mode, 'rule');
  assert.equal(direct.count, 2);
  assertNoLeaks(JSON.stringify(direct), 'direct json');

  const { out, generated, logIds } = await integration();
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);

  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    for (const [label, variant] of Object.entries(VARIANTS)) {
      const masked = (
        output.prepare('SELECT variant FROM access_logs WHERE id = ?').get(logIds[label]) as {
          variant: string;
        }
      ).variant;
      const parsed = JSON.parse(masked);
      assert.deepEqual(Object.keys(parsed).sort(), Object.keys(JSON.parse(variant)).sort());
      assertNoLeaks(masked, `variant ${label}`);
      assert.equal(
        collectStrings(parsed).some((item) => item.includes('Alice')),
        false,
      );
    }
    const papers = output
      .prepare(
        'SELECT year, papers_json FROM holiday_cache WHERE year IN (2026, 2027) ORDER BY year',
      )
      .all() as Array<{ year: number; papers_json: string }>;
    for (const row of papers) {
      assertNoLeaks(row.papers_json, `papers ${row.year}`);
    }
    assert.deepEqual(Object.keys(JSON.parse(papers[0].papers_json)[0]), ['entry']);
    assert.deepEqual(Object.keys(JSON.parse(papers[1].papers_json)[0]), ['papers']);
  } finally {
    output.close();
  }
});

function readMaskedSettings(output: Database) {
  const labels: ClientLabel[] = JSON.parse(
    (
      output.prepare("SELECT value FROM settings WHERE key = 'client_labels'").get() as {
        value: string;
      }
    ).value,
  );
  assert.equal(labels.length, LABELS.length);
  assert.deepEqual(
    labels.map((item) => item.family),
    LABELS.map((item) => item.family),
  );
  assert.deepEqual(
    labels.map((item) => item.confirmed),
    LABELS.map((item) => item.confirmed),
  );
  for (const item of labels) assert.match(item.label, /^Fixture-[0-9a-f]{8}/);
  const model = (
    output.prepare("SELECT value FROM settings WHERE key = 'ai_model'").get() as { value: string }
  ).value;
  assert.match(model, /^Fixture-[0-9a-f]{8}/);
  assertNoLeaks(JSON.stringify({ labels, model }), 'settings');
}

function assertSettingsAuditOk(out: string) {
  const report = auditFixture({
    dbPath: path.join(out, 'subdeck.db'),
    manifestPath: path.join(out, 'manifest.json'),
    outDir: out,
    deps: DEPS,
  }) as AuditReport;
  assert.equal(report.exit_code, EXIT_OK);
  assert.equal(checksOf(report).settings_values.ok, true);
  assert.equal(checksOf(report).settings_values.values_checked, 2);
}

function assertSettingsAuditBlocks(root: string, out: string) {
  const bad = copyOut(root, out, 'r7-bad-settings');
  const db = openDb(bad);
  try {
    db.prepare("UPDATE settings SET value = ? WHERE key = 'client_labels'").run(
      JSON.stringify([{ family: 'mihomo', label: 'Alice 的 iPhone', confirmed: true }]),
    );
    db.prepare("UPDATE settings SET value = ? WHERE key = 'ai_model'").run(AI_MODEL);
  } finally {
    db.close();
  }
  refreshDbDigest(bad);
  const report = auditFixture({
    dbPath: path.join(bad, 'subdeck.db'),
    manifestPath: path.join(bad, 'manifest.json'),
    outDir: bad,
    deps: DEPS,
  }) as AuditReport;
  assert.equal(report.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(report).settings_values.ok, false);
  const keys = checksOf(report).settings_values.violations.map((item) => item.key);
  assert.ok(keys.includes('client_labels[0].label'));
  assert.ok(keys.includes('ai_model'));
  const serialized = JSON.stringify(report);
  for (const leaked of ['Alice', 'iPhone', 'private-model-Alice']) {
    assert.ok(!serialized.includes(leaked), `C1 输出残留：${leaked}`);
  }
}

test('R7-B settings client_labels/ai_model 脱敏；C1 值审计可阻断残留', async () => {
  const { ctx, out, generated } = await integration();
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    readMaskedSettings(output);
  } finally {
    output.close();
  }
  assertSettingsAuditOk(out);
  assertSettingsAuditBlocks(ctx.root, out);
});

test('R7-C content_type 只保留公共 MIME 白名单，规范值不再自命中', async () => {
  assert.equal(normalizeContentType(CONTENT_TYPES.nameMime), 'application/octet-stream');
  assert.equal(normalizeContentType(CONTENT_TYPES.privateMime), 'application/octet-stream');
  assert.equal(normalizeContentType(CONTENT_TYPES.dotMime), 'application/octet-stream');
  assert.equal(normalizeContentType(CONTENT_TYPES.canonical), 'text/plain; charset=utf-8');
  assert.equal(normalizeContentType(CONTENT_TYPES.json), 'application/json; charset=utf-8');
  assert.equal(normalizeContentType(CONTENT_TYPES.param), 'text/plain');
  assert.equal(PUBLIC_MIME_TYPES.has('text/yaml'), true);
  assert.equal(PUBLIC_MIME_TYPES.has('application/xml'), true);
  assert.equal(PUBLIC_MIME_TYPES.has('application/vnd.api+json'), false);
  assert.equal(isCanonicalContentType(CONTENT_TYPES.dotMime), false);
  assert.equal(isCanonicalContentType(CONTENT_TYPES.canonical), true);

  const { source, out, checkIds } = await integration();
  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  const sourceDb = new Database(source, { readOnly: true });
  try {
    const valueOf = (label: string) => {
      const row = output
        .prepare('SELECT content_type FROM subscription_checks WHERE id = ?')
        .get(checkIds[label]);
      if (row === undefined) throw new Error(`subscription_checks 缺少 ${label}`);
      return row.content_type;
    };
    assert.equal(valueOf('nameMime'), 'application/octet-stream');
    assert.equal(valueOf('privateMime'), 'application/octet-stream');
    assert.equal(valueOf('dotMime'), 'application/octet-stream');
    assert.equal(valueOf('canonical'), 'text/plain; charset=utf-8');
    assert.equal(valueOf('json'), 'application/json; charset=utf-8');
    assert.equal(valueOf('param'), 'text/plain');

    const tokens = collectSensitiveSourceTokens(sourceDb);
    assert.equal(tokens.exact.has(CONTENT_TYPES.canonical), false);
    assert.equal(tokens.sub.has('text/plain'), false);
    assert.equal(countSensitiveEquality(sourceDb, output).hits, 0);
  } finally {
    sourceDb.close();
    output.close();
  }
});

test('R7-D C1 manifest 版本必须等于当前工具常量，旧版本 exit 2', async () => {
  const { out, generated } = await integration();
  assert.equal(generated.manifest.tool.version, TOOL_VERSION);
  assert.equal(generated.manifest.tool.masking_rules_version, MASKING_RULES_VERSION);
  assert.equal(generated.manifest.scan.patterns_version, SCAN_PATTERNS_VERSION);

  const okReport = auditFixture({
    dbPath: path.join(out, 'subdeck.db'),
    manifestPath: path.join(out, 'manifest.json'),
    outDir: out,
    deps: DEPS,
  }) as AuditReport;
  assert.equal(okReport.exit_code, EXIT_OK);
  assert.equal(checksOf(okReport).manifest.fields.tool_version, true);
  assert.equal(checksOf(okReport).manifest.fields.masking_rules_version, true);
  assert.equal(checksOf(okReport).manifest.fields.patterns_version, true);

  const old = copyOut((await integration()).ctx.root, out, 'r7-old-manifest');
  editManifest(old, (manifest) => {
    manifest.tool.version = '1.4.1';
    manifest.tool.masking_rules_version = '2026-11-10.4';
    manifest.scan.patterns_version = '2026-11-10.4';
  });
  const oldReport = auditFixture({
    dbPath: path.join(old, 'subdeck.db'),
    manifestPath: path.join(old, 'manifest.json'),
    outDir: old,
    deps: DEPS,
  }) as AuditReport;
  assert.equal(oldReport.exit_code, EXIT_AUDIT);
  assert.equal(checksOf(oldReport).manifest.fields.tool_version, false);
  assert.equal(checksOf(oldReport).manifest.fields.masking_rules_version, false);
  assert.equal(checksOf(oldReport).manifest.fields.patterns_version, false);
});
