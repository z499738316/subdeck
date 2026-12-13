/*
 * B5b 返工硬化单测：错误/审计文本脱敏、聚合成员 tools/list 并发上限。
 * 只测纯函数与注入式服务，不启服务、不读写仓库 data/。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MCP_AGGREGATION_TOOLS_CONCURRENCY } from '../src/modules/b5b/mcp/constants.js';
import { createGatewayAudit } from '../src/modules/b5b/mcp/gateway/audit.js';
import type { GatewayRequestContext } from '../src/modules/b5b/mcp/gateway/handler.js';
import type { McpEndpoint } from '../src/modules/b5b/mcp/gateway/paths.js';
import { createToolsList, mapWithConcurrency } from '../src/modules/b5b/mcp/gateway/tools-list.js';
import { sanitizeUpstreamMessage } from '../src/modules/b5b/mcp/text.js';

type CreateToolsListSeam = (options: {
  admin: ToolsListAdmin;
}) => ReturnType<typeof createToolsList>;
type AuditRecord = { detail: { tool: string; memberSlug: string } };
type ToolsListAdmin = {
  repo: {
    listMemberRows: (aggregationId: number) => Array<{ id: number; slug: string; enabled: number }>;
    listAggregationToolPrefs: (
      aggregationId: number,
    ) => Array<{ server_id: number; tool_name: string; enabled: number }>;
  };
  cache: {
    ensureMemberTools: (
      aggregationId: number,
      memberId: number,
      options: { force: boolean },
    ) => Promise<{ tools?: Array<{ name: string }> }>;
  };
};

function hasControl(value: unknown) {
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

test('B5b 硬化：sanitizeUpstreamMessage 覆盖裸 host/IP/authorization/api_key', () => {
  const canary = sanitizeUpstreamMessage(
    'connect ECONNREFUSED 192.0.2.5:3000 internal-host ' +
      'authorization: token CANARY_AUTH api_key=CANARY_KEY ' +
      'Bearer CANARY_BEARER https://secret.example/x?token=CANARY_QUERY ' +
      'fetched from service.example.com:8443',
  );
  for (const value of [
    '192.0.2.5',
    '3000',
    'internal-host',
    'CANARY_AUTH',
    'CANARY_KEY',
    'CANARY_BEARER',
    'CANARY_QUERY',
    'secret.example',
    'service.example.com',
  ]) {
    assert.equal(canary.includes(value), false, value);
  }
  assert.match(canary, /\[host\]|\[ip\]|\[url\]/);
  assert.equal(hasControl(canary), false);
});

test('B5b 硬化：网关审计 detail 对 memberSlug/名称限长并剥控制字符', () => {
  const records: AuditRecord[] = [];
  const audit = createGatewayAudit({
    auditWriter: { write: (record: AuditRecord) => records.push(record) },
  });
  audit.denied(
    {
      endpoint: { type: 'aggregation', id: 1, slug: 'agg' } as McpEndpoint,
      token: { id: 2, name: 'token', token_prefix: 'abcdefghijkl' },
      ip: '',
      userAgent: '',
      requestId: '',
    },
    {
      tool: `${'t'.repeat(5000)}__x`,
      memberSlug: `${'m'.repeat(5000)}\u0000x`,
      reason: 'unknown_tool',
    },
  );
  const detail = records[0].detail;
  assert.ok(detail.tool.length <= 128);
  assert.ok(detail.memberSlug.length <= 64);
  assert.equal(hasControl(detail.memberSlug), false);
});

test('B5b 硬化：mapWithConcurrency 保持顺序且有界', async () => {
  let active = 0;
  let maxActive = 0;
  const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8], 3, async (value) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14, 16]);
  assert.ok(maxActive <= 3, `maxActive=${maxActive}`);
});

test('B5b 硬化：聚合 tools/list 成员并发不超过上限', async () => {
  const members = Array.from({ length: 10 }, (_, index) => ({
    id: index + 1,
    slug: `m${index + 1}`,
    enabled: 1,
  }));
  let active = 0;
  let maxActive = 0;
  const admin: ToolsListAdmin = {
    repo: {
      listMemberRows: () => members,
      listAggregationToolPrefs: () => [],
    },
    cache: {
      ensureMemberTools: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        return { tools: [] };
      },
    },
  };
  const list = (createToolsList as CreateToolsListSeam)({ admin });
  const result = await list.listAggregationTools({
    endpoint: { id: 1 },
    token: {},
    params: {},
  } as GatewayRequestContext);
  assert.ok(result.result, '缺少工具列表结果');
  assert.deepEqual(result.result.tools, []);
  assert.ok(
    maxActive <= MCP_AGGREGATION_TOOLS_CONCURRENCY,
    `maxActive=${maxActive} limit=${MCP_AGGREGATION_TOOLS_CONCURRENCY}`,
  );
  assert.ok(maxActive >= 2, `并发应确实发生，maxActive=${maxActive}`);
});
