/*
 * 批次 6（01 §4.2 组三 / T26-02 终审）：能力侧关键词推断面修复的真实模块级用例。
 * - list_hosts：能力路径（qExcludeAddress）不把最近采样 IP 放进匹配面；管理页查询（不带
 *   标记）行为零改动——IP 片段仍可命中；
 * - query_audit_logs：能力路径（qScope:'output'）只匹配出参字段 action/target_name；
 *   username / detail 不再进入匹配面；不带标记的查询行为零改动。
 * 工作台分发层的传参断言在 test/ai-workbench-tools.test.ts；本文件锁定两个模块的真实行为。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createHostServices } from '../src/modules/b4/hosts/service.js';
import { createLogQueryService } from '../src/modules/logs/queries/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const NOW = 1_766_600_000_000;
const ISO = (ms: number) => new Date(ms).toISOString();

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-q-scope-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function seedHost(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO hosts (name, name_key, group_name, token_cipher, token_hash, token_hint, tags,
       last_seen_at, last_seen_ms, last_sample_json, last_agent_version, created_at, updated_at)
     VALUES ('网关主机', 'gateway', 'core', 'cipher', 'hash', 'hint-01', '["edge"]', ?, ?, ?,
       '1.2.3', ?, ?)`,
  ).run(
    ISO(NOW - 60_000),
    NOW - 60_000,
    JSON.stringify({ cpuPct: 12.5, ip: '198.51.100.42' }),
    ISO(NOW - 5000),
    ISO(NOW - 5000),
  );
}

function seedAuditRow(db: PlatformDatabase): void {
  // 审计查询内部用真实时钟（now 参数不透传），行时间取真实当前时间附近。
  db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail,
       username, ip, user_agent, request_id)
     VALUES (?, 'resource.update', 'resource', 11, '规则资源', '{"note":"内部备注甲"}', 'admin',
       '192.0.2.9', 'Mozilla/5.0', 'req-1')`,
  ).run(new Date(Date.now() - 10_000).toISOString());
}

test('主机列表：能力侧不匹配最近采样 IP，管理页搜索行为零改动', (t) => {
  const db = makeDb(t);
  seedHost(db);
  const hosts = createHostServices({
    db,
    crypto: {} as Parameters<typeof createHostServices>[0]['crypto'],
    agentVersion: '1.2.3',
    agentAssets: {} as Parameters<typeof createHostServices>[0]['agentAssets'],
    installLinkStore: {} as Parameters<typeof createHostServices>[0]['installLinkStore'],
    clock: () => NOW,
  });
  // 能力路径（qExcludeAddress: true）：IP 片段不命中，名称仍命中。
  const capability = hosts.list({
    q: '198.51.100',
    qExcludeAddress: true,
    pageSize: 50,
    offset: 0,
  }) as { total: number };
  assert.equal(capability.total, 0, '能力侧 IP 片段不命中');
  const capabilityByName = hosts.list({
    q: '网关',
    qExcludeAddress: true,
    pageSize: 50,
    offset: 0,
  }) as { total: number };
  assert.equal(capabilityByName.total, 1, '能力侧名称仍命中');
  // 管理页路径（不带标记）：行为零改动，IP 片段仍可命中。
  const httpPath = hosts.list({ q: '198.51.100', pageSize: 50, offset: 0 }) as { total: number };
  assert.equal(httpPath.total, 1, '管理页按 IP 搜索保持既有行为');
});

test('审计查询：qScope=output 只匹配出参字段，不带标记行为零改动', (t) => {
  const db = makeDb(t);
  seedAuditRow(db);
  const logs = createLogQueryService({ db, readRetentionDays: () => 90, now: () => NOW });
  const capability = (q: string) =>
    logs.listAuditLogs({ range: '30d', q, qScope: 'output', pageSize: 50 }) as {
      data: readonly unknown[];
      pagination: { total: number };
    };
  assert.equal(capability('admin').pagination.total, 0, 'username 不在能力匹配面');
  assert.equal(capability('内部备注').pagination.total, 0, 'detail 不在能力匹配面');
  assert.equal(capability('192.0.2.9').pagination.total, 0, 'ip 不在能力匹配面');
  assert.equal(capability('resource.up').pagination.total, 1, 'action（出参字段）仍命中');
  assert.equal(capability('规则资源').pagination.total, 1, 'target_name（出参字段）仍命中');
  // 管理页路径（不带标记）：行为零改动，username 仍可命中。
  const httpPath = logs.listAuditLogs({
    range: '30d',
    q: 'admin',
    pageSize: 50,
  }) as { pagination: { total: number } };
  assert.equal(httpPath.pagination.total, 1, '管理页按 username 搜索保持既有行为');
});
