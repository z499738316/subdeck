import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * 1.32.0 MCP 删除原子性回归（A16 / 测试报告 D-04）：
 * - 删除资源/聚合时，Token 撤销必须与工具开关、缓存、成员、主体删除同事务；
 * - 注入 BEFORE DELETE 触发器强制删除失败，验证整体回滚；
 * - 仅使用临时 DATA_DIR，不触碰仓库 data/。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-delete-atomicity-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = '';

const mcp = await import('../src/mcp.js');
const tokens = await import('../src/mcp-tokens.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function tokenRow(id) {
  return db.prepare('SELECT enabled, revoked_at FROM mcp_tokens WHERE id = ?').get(Number(id));
}

function assertTokenActive(id, label) {
  const row = tokenRow(id);
  assert.ok(row, `${label}：Token 行应存在`);
  assert.equal(Number(row.enabled), 1, `${label}：Token 应保持 enabled=1`);
  assert.equal(row.revoked_at, null, `${label}：Token 不应写入 revoked_at`);
}

function assertTokenRevoked(id, label) {
  const row = tokenRow(id);
  assert.ok(row, `${label}：Token 行应保留（撤销不物理删除）`);
  assert.equal(Number(row.enabled), 0, `${label}：Token 应 enabled=0`);
  assert.ok(row.revoked_at, `${label}：Token 应写入 revoked_at`);
}

/* ----------------------------- 资源删除 ----------------------------- */

test('资源删除失败：Token 撤销随事务一起回滚，成功后 Token 被撤销', () => {
  const resource = mcp.createMcpServer({
    name: '原子性资源',
    slug: 'atomic-resource',
    transport: 'http',
    url: 'https://example.com/mcp',
    allowPrivate: true,
  });
  assert.ok(resource.id > 0);
  const created = tokens.createMcpToken(
    { name: '原子性资源 Token', profile: 'full' },
    { endpointType: 'resource', endpointId: resource.id }
  );
  const tokenId = created.item.id;
  assertTokenActive(tokenId, '删除前');

  db.exec(`
    CREATE TRIGGER fail_mcp_server_delete
    BEFORE DELETE ON mcp_servers
    BEGIN
      SELECT RAISE(ABORT, 'forced_delete_failure');
    END;
  `);

  try {
    assert.throws(() => mcp.deleteMcpServer(resource.id), /forced_delete_failure/);

    assert.ok(
      db.prepare('SELECT id FROM mcp_servers WHERE id = ?').get(resource.id),
      '删除失败后资源行必须保留'
    );
    assertTokenActive(tokenId, '删除失败后');
  } finally {
    db.exec('DROP TRIGGER fail_mcp_server_delete');
  }

  const result = mcp.deleteMcpServer(resource.id);
  assert.deepEqual(result.tokenIds, [tokenId]);
  assert.equal(
    db.prepare('SELECT id FROM mcp_servers WHERE id = ?').get(resource.id),
    undefined,
    '删除成功后资源行应被移除'
  );
  assertTokenRevoked(tokenId, '删除成功后');
});

/* ----------------------------- 聚合删除 ----------------------------- */

test('聚合删除失败：成员/缓存/工具开关/Token 全部回滚，成功后级联清空并撤销 Token', () => {
  const { aggregation, member } = createAggregationWithMemberAndCache();
  const tokenId = createAggregationToken(aggregation.id);
  assertTokenActive(tokenId, '删除前');
  assertAggregationRowsBeforeDelete(aggregation, member);

  db.exec(`
    CREATE TRIGGER fail_mcp_aggregation_delete
    BEFORE DELETE ON mcp_aggregations
    BEGIN
      SELECT RAISE(ABORT, 'forced_aggregation_delete_failure');
    END;
  `);

  try {
    assertAggregationDeleteRollback(aggregation, member, tokenId);
  } finally {
    db.exec('DROP TRIGGER fail_mcp_aggregation_delete');
  }

  const result = mcp.deleteMcpAggregation(aggregation.id, { confirm: true });
  assertAggregationDeleted(aggregation, member, tokenId, result);
});

function createAggregationWithMemberAndCache() {
  const aggregation = mcp.createMcpAggregation({ name: '原子性聚合', slug: 'atomic-agg' });
  const member = mcp.createAggregationServer(aggregation.id, {
    name: '原子性成员',
    slug: 'atomic-member',
    transport: 'http',
    url: 'https://example.com/mcp',
    allowPrivate: true,
  });
  mcp.saveToolCache('aggregation_server', member.id, {
    tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object' } }],
  });
  mcp.saveAggregationToolPrefs(aggregation.id, { tools: { 'atomic-member__echo': true } });
  return { aggregation, member };
}

function createAggregationToken(aggregationId) {
  const created = tokens.createMcpToken(
    { name: '原子性聚合 Token', profile: 'full' },
    { endpointType: 'aggregation', endpointId: aggregationId }
  );
  return created.item.id;
}

function assertAggregationRowsBeforeDelete(aggregation, member) {
  const before = {
    aggregation: Boolean(db.prepare('SELECT id FROM mcp_aggregations WHERE id = ?').get(aggregation.id)),
    member: Boolean(
      db
        .prepare('SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?')
        .get(aggregation.id, member.id)
    ),
    cache: Boolean(
      db
        .prepare('SELECT server_id FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
        .get('aggregation_server', member.id)
    ),
    toolPref: Boolean(
      db
        .prepare(
          'SELECT tool_name FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?'
        )
        .get(aggregation.id, member.id, 'echo')
    ),
  };
  assert.deepEqual(before, { aggregation: true, member: true, cache: true, toolPref: true });
}

function assertAggregationDeleteRollback(aggregation, member, tokenId) {
  assert.throws(
    () => mcp.deleteMcpAggregation(aggregation.id, { confirm: true }),
    /forced_aggregation_delete_failure/
  );

  assert.ok(
    db.prepare('SELECT id FROM mcp_aggregations WHERE id = ?').get(aggregation.id),
    '删除失败后聚合行必须保留'
  );
  assert.ok(
    db
      .prepare('SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?')
      .get(aggregation.id, member.id),
    '删除失败后成员行必须保留'
  );
  assert.ok(
    db
      .prepare('SELECT server_id FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
      .get('aggregation_server', member.id),
    '删除失败后成员工具缓存必须保留'
  );
  assert.ok(
    db
      .prepare(
        'SELECT tool_name FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?'
      )
      .get(aggregation.id, member.id, 'echo'),
    '删除失败后聚合工具开关必须保留'
  );
  assertTokenActive(tokenId, '删除失败后');
}

function assertAggregationDeleted(aggregation, member, tokenId, result) {
  assert.deepEqual(result.tokenIds, [tokenId]);
  assert.deepEqual(result.memberIds, [Number(member.id)]);
  assert.equal(
    db.prepare('SELECT id FROM mcp_aggregations WHERE id = ?').get(aggregation.id),
    undefined,
    '删除成功后聚合行应被移除'
  );
  assert.equal(
    db
      .prepare('SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ?')
      .get(aggregation.id),
    undefined,
    '删除成功后成员行应级联清空'
  );
  assert.equal(
    db
      .prepare('SELECT server_id FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
      .get('aggregation_server', member.id),
    undefined,
    '删除成功后成员工具缓存应清空'
  );
  assert.equal(
    db
      .prepare('SELECT tool_name FROM mcp_aggregation_tools WHERE aggregation_id = ?')
      .get(aggregation.id),
    undefined,
    '删除成功后聚合工具开关应清空'
  );
  assertTokenRevoked(tokenId, '删除成功后');
}
