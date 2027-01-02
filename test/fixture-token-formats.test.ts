// AC-06：统一随机令牌格式（新 sk- + 48 位、旧 sdk_）后，夹具扫描/脱敏/等值
// 同时识别两种真实形状，只豁免精确 sk- 夹具哨兵。只使用合成库与运行时构造的
// 合成值，不读取任何真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { TABLE_NAMES } from '../tools/fixture/constants.ts';
import { containsSensitiveText, sanitizeText } from '../tools/fixture/deterministic.ts';
import {
  addScanHits,
  columnValues,
  emptyScan,
  scanTextValues,
  tableColumns,
} from '../tools/fixture/scan.ts';
import { isStrictSentinel } from '../tools/fixture/sentinel.ts';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
} from '../tools/fixture/sensitive-equality.ts';
import { createSyntheticSource } from './helpers/fixture-source.ts';

// 真实/近似令牌全部运行时构造，测试源码不出现完整令牌字面量。
type SyntheticSource = ReturnType<typeof createSyntheticSource>;
const NEW_REAL = 'sk-' + 'A'.repeat(48); // 新格式完整值（51 字符）
const NEW_SHORT = 'sk-' + 'B'.repeat(32); // 低于新格式长度，证明识别阈值未提高
const OLD_REAL = `sdk_${'deadbeef'}_${'a'.repeat(48)}`; // 旧格式完整值
const OLD_PREFIX_ONLY = `sdk_${'deadbeef'}`; // 仅前缀，不是完整令牌
const NEW_PREFIX = 'sk-' + 'C'.repeat(9); // 12 位前缀形状
const SK_SENTINEL = 'sk-fixture-token-0123456789abcdef';
const SK_SENTINEL_15 = 'sk-fixture-token-0123456789abcde';
const SK_SENTINEL_EXTRA = `${SK_SENTINEL}x`;
const SK_WIDE = 'sk-fixture-0123456789abcdef';

function scanOf(text: string) {
  const scan = emptyScan();
  scanTextValues(text, scan, { structured: true });
  return addScanHits(scan);
}

let ctx: SyntheticSource;
let fixtureSource: string;
let generated: ReturnType<typeof generateFixture>;

before(async () => {
  ctx = await createSyntheticSource();
  fixtureSource = path.join(ctx.root, 'token-formats-source.db');
  fs.copyFileSync(ctx.source, fixtureSource);
  const writer = new Database(fixtureSource);
  try {
    // 合成源同时含旧 sdk_ 与新 sk- 真实值，以及新格式的 MCP 前缀。
    // 注入隐藏聚合 config 的敏感键（S 类 JSON，脱敏后写入夹具哨兵）。
    writer
      .prepare('UPDATE aggregates SET config = ? WHERE id = 2')
      .run(JSON.stringify({ subscriptions: ['真实订阅'], token: OLD_REAL, secret: NEW_REAL }));
    writer.prepare('UPDATE mcp_tokens SET token_prefix = ?').run(NEW_PREFIX);
  } finally {
    writer.close();
  }
  generated = generateFixture({
    source: fixtureSource,
    out: path.join(ctx.root, 'token-formats-out'),
    quiet: true,
    logger: () => {},
  });
});

after(() => ctx?.cleanup());

function copyDb(from: string, name: string) {
  const target = path.join(ctx.root, name);
  fs.copyFileSync(from, target);
  return target;
}

test('AC-06 哨兵矩阵：只认完整精确 sk- 哨兵，近似/宽形状不算', () => {
  for (const value of [
    `sdk_${'0f'.repeat(4)}`,
    `sdk_${'0f'.repeat(4)}_${'ab'.repeat(24)}`,
    `sdtest_${'0f'.repeat(8)}`,
    SK_SENTINEL,
  ]) {
    assert.equal(isStrictSentinel(value), true, value);
  }
  for (const value of [NEW_REAL, SK_SENTINEL_15, SK_SENTINEL_EXTRA, SK_WIDE]) {
    assert.equal(isStrictSentinel(value), false, value);
  }
});

test('AC-06 扫描：新旧真实值命中，精确哨兵只豁免自身', () => {
  assert.ok(scanOf(NEW_REAL).token >= 1, '新格式完整令牌必须命中');
  assert.ok(scanOf(NEW_SHORT).token >= 1, 'sk- 32 位仍命中，证明阈值未提高');
  assert.ok(scanOf(OLD_REAL).token >= 1, '旧 sdk_ 完整令牌必须命中');
  assert.equal(scanOf(OLD_PREFIX_ONLY).token, 0, '仅 sdk_<8hex> 前缀不算完整令牌');

  const exactBare = scanOf(SK_SENTINEL);
  assert.equal(exactBare.token, 0, '精确哨兵不计 token');
  assert.equal(exactBare.structured_secret, 0);
  const exactJson = scanOf(JSON.stringify({ token: SK_SENTINEL }));
  assert.equal(exactJson.token, 0, '精确哨兵位于 JSON 敏感键也不计 token');
  assert.equal(exactJson.structured_secret, 0);

  for (const value of [SK_SENTINEL_15, SK_SENTINEL_EXTRA, SK_WIDE]) {
    assert.ok(scanOf(value).token >= 1, `近似/宽形状必须命中：${value}`);
  }

  const realJson = scanOf(JSON.stringify({ token: NEW_REAL }));
  assert.ok(realJson.structured_secret >= 1, '真实新值放在 JSON 敏感键必须至少命中一个维度');
});

test('AC-06 文本脱敏与敏感判定保留 sk-/sdk_ 规则', () => {
  for (const value of [NEW_REAL, OLD_REAL]) {
    const output = sanitizeText(`token: ${value}`, 'token-formats');
    assert.ok(!output.includes(value), '脱敏输出不得包含原值');
    assert.ok(output.includes('fixture-'), '原值应替换为夹具哨兵');
    assert.equal(containsSensitiveText(value), true);
  }
});

test('AC-06 等值检查：新 sk- 真实值泄漏命中', () => {
  const outPath = copyDb(path.join(generated.out, 'subdeck.db'), 'token-formats-leak.db');
  const leak = new Database(outPath);
  try {
    leak.prepare("UPDATE settings SET value = ? WHERE key = 'log_retention_days'").run(NEW_REAL);
  } finally {
    leak.close();
  }

  const sourceRead = new Database(fixtureSource, { readOnly: true });
  const leakRead = new Database(outPath, { readOnly: true });
  try {
    const equality = countSensitiveEquality(sourceRead, leakRead);
    assert.ok(equality.hits > 0, '源库真实新值出现在输出时必须命中');
    assert.ok(
      equality.columns.some((item) => item.table === 'settings'),
      '命中位置必须包含 settings',
    );
    assert.ok(!JSON.stringify(equality).includes(NEW_REAL), '报告不得输出源敏感值');
  } finally {
    sourceRead.close();
    leakRead.close();
  }
});

test('AC-06 等值检查：精确哨兵不进入源 token 集，输出哨兵 0 命中', () => {
  const sentinelSourcePath = copyDb(ctx.source, 'token-formats-sentinel-source.db');
  const writer = new Database(sentinelSourcePath);
  try {
    writer
      .prepare('UPDATE aggregates SET config = ? WHERE id = 2')
      .run(JSON.stringify({ subscriptions: ['真实订阅'], token: SK_SENTINEL }));
  } finally {
    writer.close();
  }

  const sentinelOutPath = copyDb(
    path.join(generated.out, 'subdeck.db'),
    'token-formats-sentinel-out.db',
  );
  const outWriter = new Database(sentinelOutPath);
  try {
    outWriter
      .prepare("UPDATE settings SET value = ? WHERE key = 'log_retention_days'")
      .run(SK_SENTINEL);
  } finally {
    outWriter.close();
  }

  const sourceRead = new Database(sentinelSourcePath, { readOnly: true });
  const outRead = new Database(sentinelOutPath, { readOnly: true });
  try {
    const tokens = collectSensitiveSourceTokens(sourceRead);
    assert.equal(tokens.exact.has(SK_SENTINEL), false, '精确哨兵不得进入 exact 源 token');
    assert.equal(tokens.sub.has(SK_SENTINEL), false, '精确哨兵不得进入 sub 源 token');
    const equality = countSensitiveEquality(sourceRead, outRead);
    assert.equal(equality.hits, 0, '输出中的精确哨兵不应命中');
  } finally {
    sourceRead.close();
    outRead.close();
  }
});

test('AC-06 夹具生成：新旧真实值均被替换，自检 0 命中，token_prefix 保持 sdk_', () => {
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.scan.token, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.equal(generated.manifest.scan.sensitive_equality_hits, 0);
  assert.equal(generated.manifest.masking.sensitive_equality_hits, 0);

  const output = new Database(path.join(generated.out, 'subdeck.db'), { readOnly: true });
  try {
    const values = [];
    for (const table of TABLE_NAMES) {
      for (const column of tableColumns(output, table)) {
        for (const value of columnValues(output, table, column)) values.push(value);
      }
    }
    for (const token of [OLD_REAL, NEW_REAL, NEW_PREFIX]) {
      assert.ok(
        values.every((value) => !value.includes(token)),
        '输出不得包含源库真实令牌或真实前缀',
      );
    }
    const prefix = (
      output.prepare('SELECT token_prefix FROM mcp_tokens').get() as { token_prefix: string }
    ).token_prefix;
    assert.match(prefix, /^sdk_[0-9a-f]{8}$/);
    const aggregateConfig = (
      output.prepare('SELECT config FROM aggregates WHERE id = 2').get() as { config: string }
    ).config;
    assert.ok(!aggregateConfig.includes(OLD_REAL), '输出不得含旧真实值');
    assert.ok(!aggregateConfig.includes(NEW_REAL), '输出不得含新真实值');
    assert.match(aggregateConfig, /fixture-token-/, '敏感键替换为夹具 token 哨兵');
  } finally {
    output.close();
  }
});
