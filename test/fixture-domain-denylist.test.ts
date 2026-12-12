// 夹具生产域名 denylist：公开仓库不内置真实域名，由选项或环境变量注入。
import assert from 'node:assert/strict';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { buildMultiMatcher } from '../tools/fixture/multi-match.mjs';
import { generateFixtureKey } from '../tools/fixture/crypto.mjs';
import { emptyScan, scanTextValues } from '../tools/fixture/scan.mjs';
import {
  DENY_DOMAINS_ENV,
  deniedDomainsFromEnv,
  scanOutputDatabase,
} from '../tools/fixture/output-scan.mjs';
import { createSyntheticSource } from './helpers/fixture-source.ts';

const DOMAIN = 'fixture-denied.test';
const NO_MATCHERS = { exact: new Set(), matcher: buildMultiMatcher([]) };
type OutputScanOptions = { db: Database; key: Buffer; matchers: typeof NO_MATCHERS };

function scanDomain(value: string, deniedDomains?: string | string[]) {
  const scan = emptyScan();
  (
    scanTextValues as (
      text: string,
      scan: ReturnType<typeof emptyScan>,
      options: { structured: boolean; deniedDomains?: string | string[] },
    ) => void
  )(value, scan, { structured: false, deniedDomains });
  return scan.production_domain;
}

test('默认空 denylist 不命中任何域名', () => {
  assert.equal(scanDomain(`https://${DOMAIN}/x`), 0);
  assert.equal(scanDomain('https://subdeck.example.com/x'), 0);
});

test('注入 denylist 按 host/后缀命中且大小写不敏感', () => {
  assert.equal(scanDomain(`https://${DOMAIN}/x`, [DOMAIN]), 1);
  assert.equal(scanDomain(`https://${DOMAIN.toUpperCase()}/x`, [DOMAIN]), 1);
  assert.equal(scanDomain(`https://a.b.${DOMAIN}:8443/x`, [DOMAIN]), 1);
  assert.equal(scanDomain(`访问 ${DOMAIN}。`, [DOMAIN]), 1);
  assert.equal(scanDomain(`mailto:alice@${DOMAIN}`, [DOMAIN]), 1);
});

test('denylist 不误伤相似域名或父域拼接', () => {
  assert.equal(scanDomain(`https://not${DOMAIN}/x`, [DOMAIN]), 0);
  assert.equal(scanDomain(`https://${DOMAIN}.attacker.example/x`, [DOMAIN]), 0);
  assert.equal(scanDomain('https://fixture-denied.test.example/x', [DOMAIN]), 0);
});

test('每个值最多计 1，字符串形式按逗号分隔', () => {
  const value = `https://a.${DOMAIN}/1 https://b.${DOMAIN}/2 ${DOMAIN.toUpperCase()}`;
  assert.equal(scanDomain(value, [DOMAIN]), 1);
  assert.equal(scanDomain(value, `other.test, ${DOMAIN}`), 1);
  assert.equal(scanDomain('https://other.test/x', `other.test, ${DOMAIN}`), 1);
});

test('deniedDomainsFromEnv 读取逗号分隔列表并归一化', () => {
  assert.deepEqual(
    deniedDomainsFromEnv({ [DENY_DOMAINS_ENV]: ` A.test,${DOMAIN.toUpperCase()} ` }),
    ['a.test', DOMAIN],
  );
  assert.deepEqual(deniedDomainsFromEnv({}), []);
});

test('scanOutputDatabase 从环境变量读取 denylist', async (t) => {
  const ctx = await createSyntheticSource();
  t.after(() => ctx.cleanup());
  const db = new Database(ctx.source);
  const previous = process.env[DENY_DOMAINS_ENV];
  try {
    db.prepare(
      "INSERT INTO audit_logs (created_at, action, target_name) VALUES ('2026-12-06T00:00:00Z', 'fixture_scan', ?)",
    ).run(`https://sub.${DOMAIN}/fixture`);
    process.env[DENY_DOMAINS_ENV] = DOMAIN;
    const scan = (
      scanOutputDatabase as (options: OutputScanOptions) => ReturnType<typeof scanOutputDatabase>
    )({
      db,
      key: generateFixtureKey(),
      matchers: NO_MATCHERS,
    }).scan;
    assert.equal(scan.production_domain, 1);
  } finally {
    if (previous === undefined) delete process.env[DENY_DOMAINS_ENV];
    else process.env[DENY_DOMAINS_ENV] = previous;
    db.close();
  }
});
