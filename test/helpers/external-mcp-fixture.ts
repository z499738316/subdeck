/*
 * 外部 MCP 测试夹具（Phase 4 批 7 / F9）：临时 DATA_DIR + 随机 secret.key + 真 DB +
 * 假 MCP HTTP 上游（不真实外连）+ 注入 DNS 桩（fake-IP 保留段 198.18.0.0/15）+ spawn/WebSocket spy。
 * 仅服务于后端单测；全部临时目录在 t.after 清理，不触碰仓库 data/。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import {
  encryptCiphertext,
  decryptCiphertext,
  generateSecretKey,
} from '../../src/platform/crypto.js';
import { createMcpCrypto } from '../../src/modules/b5b/mcp/crypto.js';
import { createMcpRepository } from '../../src/modules/b5b/mcp/repository.js';
import { createToolCacheService } from '../../src/modules/b5b/mcp/cache.js';
import { createMcpUpstream } from '../../src/modules/b5b/mcp/upstream/index.js';
import { createExternalMcpPort } from '../../src/modules/b5b/mcp/external-port.js';
import { createExternalMcpService } from '../../src/modules/ai-workbench/external/service.js';
import { createExternalRateLimiter } from '../../src/modules/ai-workbench/external/rate-limit.js';
import { TOOL_NAMES } from '../../src/modules/ai-workbench/tools/schemas.js';
import { WRITE_TOOL_NAMES } from '../../src/modules/ai-workbench/tools/write-schemas.js';
import { fakeJsonBody, fakeTextBody } from './mcp-fake-upstream.ts';
import type { PlatformDatabase } from '../../src/types/db.js';

type Db = PlatformDatabase;

export interface CacheTool {
  name: string;
  originalName?: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
}

export function readTool(name: string, overrides: Partial<CacheTool> = {}): CacheTool {
  return {
    name,
    originalName: name,
    title: `只读工具 ${name}`,
    description: `读取 ${name} 的只读数据`,
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    ...overrides,
  };
}

export interface FakeUpstreamState {
  tools: CacheTool[];
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  fetched: Array<{ url: string; method: string; headers: unknown }>;
  spawnCalls: string[];
  wsConstructed: number;
  onToolCall: (
    name: string,
    args: Record<string, unknown>,
    extra: { signal?: AbortSignal; url: string },
  ) => unknown;
  onFetch?: (request: { url: string; body: string; signal?: AbortSignal }) => unknown;
}

export interface ExternalTestEnv {
  dataDir: string;
  db: Db;
  crypto: ReturnType<typeof createMcpCrypto>;
  repo: ReturnType<typeof createMcpRepository>;
  cache: ReturnType<typeof createToolCacheService>;
  upstream: ReturnType<typeof createMcpUpstream>;
  port: ReturnType<typeof createExternalMcpPort>;
  service: ReturnType<typeof createExternalMcpService>;
  audit: Array<Record<string, unknown>>;
  clock: { now(): number; advance(ms: number): void; set(next: number): void };
  state: FakeUpstreamState;
  reservedNames: ReadonlySet<string>;
  seedServer(input: {
    id?: number;
    name?: string;
    transport?: string;
    enabled?: number;
    builtin?: number;
    config?: Record<string, unknown>;
    cipher?: string;
    updatedAt?: string;
    slug?: string;
  }): number;
  seedCache(serverId: number, tools: CacheTool[]): void;
  seedPref(serverId: number, toolName: string, enabled: boolean, updatedAt?: string): void;
  seedAgent(name?: string, enabled?: number): number;
  builtinAgentId(name?: string): number;
  createRun(agentId: number, options?: { source?: string; conversationId?: number | null }): number;
  authorize(
    agentId: number,
    grants: Array<{ serverId: number; toolName: string }>,
  ): ReturnType<ReturnType<typeof createExternalMcpService>['updateExternalGrants']>;
  close(): void;
}

function initResult() {
  return {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'fake-external', version: '1' },
  };
}

function responseHeaders(type: string) {
  return {
    get: (name: string) =>
      name.toLowerCase() === 'content-type' || name.toLowerCase() === 'mcp-session-id'
        ? type
        : null,
  };
}

async function handleFakeFetch(
  state: FakeUpstreamState,
  url: unknown,
  init: unknown,
): Promise<unknown> {
  const options = (init || {}) as {
    method?: string;
    body?: string;
    headers?: unknown;
    signal?: AbortSignal;
  };
  const rawBody = String(options.body ?? '');
  state.fetched.push({
    url: String(url),
    method: String(options.method ?? ''),
    headers: options.headers,
  });
  if (state.onFetch) {
    const custom = await state.onFetch({ url: String(url), body: rawBody, signal: options.signal });
    if (custom !== undefined) return custom;
  }
  let parsed: {
    id?: unknown;
    method?: string;
    params?: { name?: string; arguments?: Record<string, unknown> };
  };
  try {
    parsed = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    parsed = {};
  }
  const method = String(parsed.method ?? '');
  if (!method || method.startsWith('notifications/')) {
    return { status: 202, headers: responseHeaders('text/plain'), body: fakeTextBody('') };
  }
  const reply = (result: unknown) => ({
    status: 200,
    headers: responseHeaders('application/json'),
    body: fakeJsonBody({ jsonrpc: '2.0', id: parsed.id, result }),
  });
  if (method === 'initialize') return reply(initResult());
  if (method === 'tools/list') return reply({ tools: state.tools });
  if (method !== 'tools/call') return reply({});
  const name = String(parsed.params?.name ?? '');
  const args = (parsed.params?.arguments ?? {}) as Record<string, unknown>;
  state.calls.push({ name, args });
  const result = await state.onToolCall(name, args, { signal: options.signal, url: String(url) });
  if (result && typeof result === 'object' && 'status' in (result as object)) {
    const failure = result as { status: number; bodyText?: string };
    return {
      status: failure.status,
      headers: responseHeaders('text/plain'),
      body: fakeTextBody(failure.bodyText ?? 'error'),
    };
  }
  return reply(result);
}

function makeFakeFetch(state: FakeUpstreamState) {
  return (url: unknown, init: unknown) => handleFakeFetch(state, url, init);
}

function baseConfig(url: string, extra: Record<string, unknown> = {}) {
  return {
    command: '',
    args: [],
    url,
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: 5,
    ...extra,
  };
}

function createClock() {
  const clockState = { value: 1_700_000_000_000 };
  return {
    now: () => clockState.value,
    advance: (ms: number) => {
      clockState.value += ms;
    },
    set: (next: number) => {
      clockState.value = next;
    },
  };
}

function createFixtureCrypto(key: Buffer, decryptFails: boolean) {
  return createMcpCrypto({
    keyPresent: true,
    encryptSecret: (plain) => encryptCiphertext(key, String(plain)),
    decryptSecret: (cipher) => {
      if (decryptFails) throw new Error('测试注入：解密失败');
      const plain = decryptCiphertext(key, String(cipher));
      if (plain === null) throw new Error('测试注入：密文无法解密');
      return plain;
    },
  });
}

function createSpyUpstream(state: FakeUpstreamState, dnsAddress: string) {
  const fakeLookup = async () => [
    { address: dnsAddress, family: dnsAddress.includes(':') ? 6 : 4 },
  ];
  class SpyWebSocket {
    constructor() {
      state.wsConstructed += 1;
      throw new Error('工作台不应构造 WebSocket（测试 spy）');
    }
  }
  return createMcpUpstream({
    fetchImpl: makeFakeFetch(state) as never,
    dnsLookup: fakeLookup as never,
    spawnImpl: ((...args: unknown[]) => {
      state.spawnCalls.push(String(args[0] ?? ''));
      throw new Error('工作台不应 spawn 子进程（测试 spy）');
    }) as never,
    WebSocketImpl: SpyWebSocket as never,
    MCP_INIT_TIMEOUT_MS: 2000,
  });
}

function createSeedServer(
  db: Db,
  crypto: ReturnType<typeof createMcpCrypto>,
  url: string,
  slugState: { seq: number },
) {
  return (
    input: {
      id?: number;
      name?: string;
      transport?: string;
      enabled?: number;
      builtin?: number;
      config?: Record<string, unknown>;
      cipher?: string;
      updatedAt?: string;
      slug?: string;
    } = {},
  ): number => {
    const id = input.id ?? 1;
    slugState.seq += 1;
    const now = input.updatedAt ?? '2026-12-01T00:00:00.000Z';
    const cipher =
      input.cipher ?? crypto.encryptSecret(JSON.stringify(baseConfig(url, input.config ?? {})));
    db.prepare(
      `INSERT INTO mcp_servers
         (id, name, slug, transport, config_cipher, host, enabled, direct_enabled, builtin,
          last_check_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', ?, 0, ?, 'unknown', ?, ?)`,
    ).run(
      id,
      input.name ?? `示例只读服务器 ${id}`,
      input.slug ?? `mcp-${id}-${slugState.seq}`,
      input.transport ?? 'http',
      cipher,
      input.enabled ?? 1,
      input.builtin ?? 0,
      now,
      now,
    );
    return id;
  };
}

function createRunMethod(db: Db) {
  return (
    agentId: number,
    opts: { source?: string; conversationId?: number | null } = {},
  ): number => {
    const source = opts.source ?? 'conversation';
    let conversationId = opts.conversationId;
    if (conversationId === undefined) {
      const conv = db
        .prepare(
          "INSERT INTO ai_workbench_conversations (title, status, created_at, updated_at, last_message_at) VALUES ('aiwb-p4b7-run', 'active', 1, 1, 1)",
        )
        .run();
      conversationId = Number(conv.lastInsertRowid);
    }
    const info = db
      .prepare(
        `INSERT INTO ai_workbench_runs
           (conversation_id, source, agent_id, agent_reason, status, input, title, model, started_by, created_at)
         VALUES (?, ?, ?, 'specified', 'completed', 'probe', 'probe', 'unit-model', 'admin', 1)`,
      )
      .run(conversationId, source, agentId);
    return Number(info.lastInsertRowid);
  };
}

function seedAgentRow(db: Db, name?: string, enabled = 1): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_agents
         (name, builtin, system_prompt, tool_policy, budget_policy, enabled, revision, created_at, updated_at)
       VALUES (?, 0, '测试提示词', '[]', '{}', ?, 1, 1, 1)`,
    )
    .run(name ?? `external-role-${Date.now()}`, enabled);
  return Number(info.lastInsertRowid);
}

function seedPrefRow(
  db: Db,
  serverId: number,
  toolName: string,
  enabled: boolean,
  updatedAt?: string,
): void {
  db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(serverId, toolName, enabled ? 1 : 0, updatedAt ?? '2026-12-01T00:00:00.000Z');
}

function createEnvCore(
  db: Db,
  key: Buffer,
  options: { dnsAddress?: string; decryptFails?: boolean },
) {
  const clock = createClock();
  const crypto = createFixtureCrypto(key, options.decryptFails === true);
  const state: FakeUpstreamState = {
    tools: [],
    calls: [],
    fetched: [],
    spawnCalls: [],
    wsConstructed: 0,
    onToolCall: () => ({ content: [{ type: 'text', text: 'ok' }] }),
  };
  const upstream = createSpyUpstream(state, options.dnsAddress ?? '198.18.0.1');
  const repo = createMcpRepository(db);
  const cache = createToolCacheService({ repo, crypto, upstream, clock: clock.now });
  const port = createExternalMcpPort({ repo, crypto, cache, upstream });
  const reservedNames = new Set<string>([...TOOL_NAMES, ...WRITE_TOOL_NAMES]);
  const audit: Array<Record<string, unknown>> = [];
  const auditWriter = {
    write(entry: Record<string, unknown>) {
      audit.push(JSON.parse(JSON.stringify(entry)) as Record<string, unknown>);
    },
  };
  const limiter = createExternalRateLimiter({ clock: clock.now });
  const service = createExternalMcpService({
    db,
    port,
    reservedNames,
    audit: auditWriter as never,
    clock: clock.now,
    limiter,
    warn: () => {},
  });
  return { clock, crypto, state, upstream, repo, cache, port, audit, reservedNames, service };
}

function builtinAgentIdFrom(db: Db, name = '值班诊断员'): number {
  const row = db.prepare('SELECT id FROM ai_workbench_agents WHERE name = ?').get(name) as
    { id: number } | undefined;
  if (!row) throw new Error(`内置角色不存在：${name}`);
  return Number(row.id);
}

function closeEnv(db: Db, dataDir: string): void {
  try {
    db.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

export function createExternalTestEnv(
  t: { after(fn: () => unknown): unknown },
  options: {
    url?: string;
    dnsAddress?: string;
    decryptFails?: boolean;
    seedServer?: boolean;
  } = {},
): ExternalTestEnv {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b7-'));
  fs.chmodSync(dataDir, 0o700);
  const key = generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  const core = createEnvCore(db, key, options);
  const slugState = { seq: 0 };
  const env: ExternalTestEnv = {
    dataDir,
    db,
    ...core,
    seedServer: createSeedServer(
      db,
      core.crypto,
      options.url ?? 'https://mcp.example.test/mcp',
      slugState,
    ),
    seedCache: (serverId, tools) => core.cache.saveToolCache('resource', serverId, { tools }),
    seedPref: (serverId, toolName, enabled, updatedAt) =>
      seedPrefRow(db, serverId, toolName, enabled, updatedAt),
    seedAgent: (name, enabled) => seedAgentRow(db, name, enabled),
    builtinAgentId: (name) => builtinAgentIdFrom(db, name),
    createRun: createRunMethod(db),
    authorize: (agentId, grants) =>
      core.service.updateExternalGrants(
        { agentId, grants },
        { username: 'admin', ip: '203.0.113.10', requestId: 'req-test' },
      ),
    close: () => closeEnv(db, dataDir),
  };
  t.after(() => env.close());
  return env;
}
