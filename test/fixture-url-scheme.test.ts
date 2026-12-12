// E5(a)：URL scheme 大小写回归。URL_RE 是 /gi，前置门必须大小写不敏感；
// 否则大写/混合 scheme 的源敏感 URL 组件（path/query/username/password/hash）
// 不再进入等值 token 集合，植入残留后等值检查漏检。只使用合成库，不读取真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
} from '../tools/fixture/sensitive-equality.mjs';
import { generateFixture } from '../tools/fixture-snapshot.mjs';
import { createSyntheticSource } from './helpers/fixture-source.js';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;

const CASES = [
  { scheme: 'HTTP', tag: 'H1' },
  { scheme: 'Https', tag: 'H2' },
  { scheme: 'hTtP', tag: 'H3' },
];

function urlsFor({ scheme, tag }: { scheme: string; tag: string }) {
  const wholeUrl = `${scheme}://private.example.org/Path${tag}x9/leaf?q=Query${tag}y7&token=Token${tag}z5#Hash${tag}w3`;
  const authUrl = `${scheme}://User${tag}a1:Pass${tag}b2@private.example.org/AuthPath${tag}c4?q=AuthQuery${tag}d6#AuthHash${tag}e8`;
  const components = [
    'private.example.org',
    `Path${tag}x9`,
    `Query${tag}y7`,
    `Token${tag}z5`,
    `Hash${tag}w3`,
    `User${tag}a1`,
    `Pass${tag}b2`,
    `AuthPath${tag}c4`,
    `AuthQuery${tag}d6`,
    `AuthHash${tag}e8`,
  ];
  return { wholeUrl, authUrl, components };
}

// 源敏感设置项换成大写/混合 scheme URL；返回只读源库路径。
function prepareSource(ctx: SyntheticSource, tag: string, wholeUrl: string, authUrl: string) {
  const sourcePath = path.join(ctx.root, `${tag}-source.db`);
  fs.copyFileSync(ctx.source, sourcePath);
  const write = new Database(sourcePath);
  write.prepare("UPDATE settings SET value = ? WHERE key = 'ai_base_url'").run(wholeUrl);
  write.prepare("UPDATE settings SET value = ? WHERE key = 'web_search_endpoint'").run(authUrl);
  write.close();
  return sourcePath;
}

function assertSourceTokens(
  sourcePath: string,
  scheme: string,
  wholeUrl: string,
  components: string[],
) {
  const source = new Database(sourcePath, { readOnly: true });
  try {
    const tokens = collectSensitiveSourceTokens(source);
    for (const token of components) {
      assert.ok(tokens.sub.has(token), `${scheme} 缺少组件 token：${token}`);
    }
    assert.ok(tokens.exact.has(wholeUrl), `${scheme} 整条 URL 必须仍在 exact 集合`);
  } finally {
    source.close();
  }
}

// 在输出长文本中间植入 path/query/userinfo/hash 残留，返回残留库路径。
function plantLeaks(
  ctx: SyntheticSource,
  cleanOutput: string,
  { tag, wholeUrl, components }: { tag: string; wholeUrl: string; components: string[] },
) {
  const leakPath = path.join(ctx.root, `${tag}-leak.db`);
  fs.copyFileSync(cleanOutput, leakPath);
  const leak = new Database(leakPath);
  const pad = (text: string) => `${'x'.repeat(5000)}${text}${'y'.repeat(5000)}`;
  const [, pathToken, queryToken, tokenQuery, hash, user, pass, authPath, authQuery, authHash] =
    components;
  leak
    .prepare("UPDATE settings SET value = ? WHERE key = 'log_retention_days'")
    .run(pad(pathToken));
  leak
    .prepare("UPDATE settings SET value = ? WHERE key = 'ai_thinking_mode'")
    .run(pad(`${queryToken} ${tokenQuery} ${hash}`));
  leak.prepare("UPDATE settings SET value = ? WHERE key = 'police_number'").run(wholeUrl);
  leak
    .prepare("UPDATE settings SET value = ? WHERE key = 'icp_number'")
    .run(pad([user, pass, authPath, authQuery, authHash].join(' ')));
  leak.close();
  return leakPath;
}

function assertEquality(
  sourcePath: string,
  leakPath: string,
  scheme: string,
  wholeUrl: string,
  components: string[],
) {
  const source = new Database(sourcePath, { readOnly: true });
  const leak = new Database(leakPath, { readOnly: true });
  try {
    const equality = countSensitiveEquality(source, leak);
    assert.ok(equality.hits > 0, `${scheme} 的 path/query 残留必须被等值检查命中`);
    const settingsValue = equality.columns.find(
      (item) => item.table === 'settings' && item.column === 'value',
    );
    assert.ok(settingsValue, `${scheme} 命中位置必须包含 settings.value`);
    assert.ok(
      settingsValue.count >= components.length,
      `${scheme} 命中数应覆盖全部组件 token：${settingsValue.count} < ${components.length}`,
    );
    assert.ok(!JSON.stringify(equality).includes(wholeUrl), '报告不得包含源敏感 URL');
  } finally {
    source.close();
    leak.close();
  }
}

test('EQ 大写/混合 scheme URL 的 path/query/userinfo/hash 仍被等值检查命中', async (t) => {
  const ctx = await createSyntheticSource();
  t.after(() => ctx.cleanup());
  const outputDir = path.join(ctx.root, 'scheme-out');
  generateFixture({ source: ctx.source, out: outputDir, quiet: true, logger: () => {} });
  const cleanOutput = path.join(outputDir, 'subdeck.db');
  for (const item of CASES) {
    const { scheme } = item;
    const { wholeUrl, authUrl, components } = urlsFor(item);
    const sourcePath = prepareSource(ctx, item.tag, wholeUrl, authUrl);
    assertSourceTokens(sourcePath, scheme, wholeUrl, components);
    const leakPath = plantLeaks(ctx, cleanOutput, { ...item, wholeUrl, components });
    assertEquality(sourcePath, leakPath, scheme, wholeUrl, components);
  }
});
