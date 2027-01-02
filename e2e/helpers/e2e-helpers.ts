import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';

/*
 * R1 E2E 共用工具：真实后端 + 临时 DATA_DIR（由 playwright.config 提供）。
 * 所有测试对象使用 R1-T- 前缀，创建后记录，afterAll 统一清理。
 * 任何 token/密钥只保存在内存，不写日志、不写 manifest、不进截图。
 */

export const BASE_PATH = '';

/**
 * 管理员密码只能由运行环境提供：playwright.config.ts 会在加载时生成本次运行唯一密码，
 * 写入 E2E_ADMIN_PASSWORD 后再 fork worker 与启动 webServer；显式设置该变量可覆盖。
 */
export function requireAdminPassword(): string {
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!password) {
    throw new Error(
      '缺少管理员密码：环境变量 E2E_ADMIN_PASSWORD 未设置。请通过 e2e/playwright.config.ts 运行 E2E（配置加载时会注入每次运行唯一的密码），外部显式设置该变量仅用于覆盖。',
    );
  }
  return password;
}

export const ADMIN_PASSWORD = requireAdminPassword();
export const VISUAL_DIR =
  process.env.E2E_VISUAL_DIR || path.resolve(import.meta.dirname, '..', '..', '.quality/visual');
export const E2E_SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || path.join(VISUAL_DIR, 'e2e');
const VISUAL_TASK = path.basename(VISUAL_DIR) || 'e2e-visual';

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export async function loginApi(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BASE_PATH}/api/v1/auth/login`, {
    data: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(response.status(), 'API 登录应成功').toBe(200);
}

export async function loginViaUi(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await page.locator('input[name="username"]').fill('admin');
  await page.locator('#login-password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

export async function gotoHash(page: Page, hash: string): Promise<void> {
  const normalized = hash.startsWith('#') ? hash : `#${hash}`;
  await page.goto(`${BASE_PATH}/${normalized}`);
}

export interface ResourceFixture {
  id: number;
  name: string;
  slug: string;
  /** 资源不再对外发布：API 不再返回 accessToken，字段仅为兼容旧夹具保留可选。 */
  accessToken?: string;
}

export interface AggregateFixture {
  id: number;
  name: string;
  slug: string;
  kind: string;
  /** 聚合访问密钥由服务端在创建响应中回显（仅测试内存使用，不写日志）。 */
  accessToken: string;
  publicPath: string;
}

export interface McpFixture {
  serverId: number;
  aggregationId: number;
  memberId: number;
  tokenId: number;
}

export interface ChannelFixture {
  channelId: number;
}

export interface Fixtures {
  prefix: string;
  ruleProxy: ResourceFixture;
  ruleReplace: ResourceFixture;
  tvbox: ResourceFixture;
  bookSource: ResourceFixture;
  opml: ResourceFixture;
  raw: ResourceFixture;
  aiModel: ResourceFixture;
  aggRules: AggregateFixture;
  aggTvbox: AggregateFixture;
  aggAi: AggregateFixture;
  aggBookSource: AggregateFixture;
  aggProfile: AggregateFixture;
  mcp: McpFixture;
  channel: ChannelFixture;
  secrets: string[];
}

async function expectJsonStatus(
  response: { status(): number; text(): Promise<string> },
  status: number,
) {
  expect(response.status(), await response.text()).toBe(status);
}

export async function createResource(
  request: APIRequestContext,
  body: Record<string, unknown>,
): Promise<ResourceFixture> {
  const response = await request.post(`${BASE_PATH}/api/v1/resources`, { data: body });
  await expectJsonStatus(response, 201);
  const payload = (await response.json()) as { data: { resource: ResourceFixture } };
  return payload.data.resource;
}

export async function createAggregate(
  request: APIRequestContext,
  body: Record<string, unknown>,
): Promise<AggregateFixture> {
  const response = await request.post(`${BASE_PATH}/api/v1/aggregates`, { data: body });
  await expectJsonStatus(response, 201);
  const payload = (await response.json()) as { data: { aggregate: AggregateFixture } };
  // 3.0 不再回显 accessToken：测试自己生成并提交，公开链接仍用同一明文。
  return { ...payload.data.aggregate, accessToken: String(body.accessToken ?? '') };
}

function makeSeedToken(label: string): string {
  return `R1-T-${label}-${crypto.randomBytes(8).toString('hex')}`;
}

/** 与 src/platform/crypto.ts 相同的 v1 密文格式：AES-256-GCM，v1.<iv>.<tag>.<data>（base64url）。 */
function encryptAccessKey(secretKey: Buffer, value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

/** 与 access-keys/model.ts 的 maskSecret 同口径：最多暴露前 4 + 末 4 位。 */
function accessKeyHint(value: string): string {
  if (value.length <= 8) return '****';
  const tail = value.slice(-4);
  return value.length <= 24 ? `****${tail}` : `${value.slice(0, 4)}****${tail}`;
}

/**
 * 直接播种 `kind=substore` 聚合夹具：
 * - 3.0 API 创建订阅聚合会同步 Sub-Store 组合订阅，本机 e2e 不启动订阅引擎
 *   （SUBSTORE_EMBEDDED=false），且公开 API 已不接受旧 collection 入参，因此仅在
 *   临时 DATA_DIR 的测试库写入夹具（唯一前缀、测试内/afterAll 经 API 删除，读接口
 *   仍走真实服务），不会触发引擎请求；
 * - 访问密钥按当前数据结构写入 `aggregate_access_keys`（AES-256-GCM 密文 + HMAC
 *   摘要 + 掩码）；受保护徽标与链接按启用密钥表计算。
 */
export async function seedSubstoreAggregate(
  request: APIRequestContext,
  input: {
    name: string;
    slug: string;
    accessToken?: string;
  },
): Promise<AggregateFixture> {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir) throw new Error('E2E_DATA_DIR 未设置，无法播种 substore 聚合');
  const accessToken = input.accessToken ?? '';
  const secretKeyPath = path.join(dataDir, 'secret.key');
  const secretKey = accessToken ? fs.readFileSync(secretKeyPath) : null;
  if (secretKey && secretKey.length !== 32) throw new Error('E2E secret.key 长度应为 32 字节');
  const now = new Date().toISOString();
  const db = new DatabaseSync(path.join(dataDir, 'subdeck.db'));
  let id: number;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const result = db
      .prepare(
        `INSERT INTO aggregates
           (slug, name, kind, rule_ids, rule_policies, options, config,
            enabled, hidden, revision, expires_at, created_at, updated_at)
         VALUES (?, ?, 'substore', '[]', '{}', '{}', '{}', 1, 0, 1, NULL, ?, ?)`,
      )
      .run(input.slug, input.name, now, now);
    id = Number(result.lastInsertRowid);
    if (secretKey) {
      const digest = crypto.createHmac('sha256', secretKey).update(accessToken).digest('hex');
      db.prepare(
        `INSERT INTO aggregate_access_keys
           (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled,
            last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
            created_at, updated_at)
         VALUES (?, '默认密钥', '', ?, ?, ?, 1, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
      ).run(
        id,
        encryptAccessKey(secretKey, accessToken),
        accessKeyHint(accessToken),
        digest,
        now,
        now,
      );
    }
  } finally {
    db.close();
  }
  const detail = await request.get(`${BASE_PATH}/api/v1/aggregates/${id}`);
  expect(detail.status(), await detail.text()).toBe(200);
  return {
    id,
    name: input.name,
    slug: input.slug,
    kind: 'substore',
    accessToken,
    publicPath: `/sub/${input.slug}`,
  };
}

type ResourceSeeds = Pick<Fixtures, 'ruleProxy' | 'ruleReplace' | 'tvbox'>;
type OtherResourceSeeds = Pick<Fixtures, 'bookSource' | 'opml' | 'raw' | 'aiModel'>;
type RuleAggregateSeeds = Pick<Fixtures, 'aggRules' | 'aggTvbox' | 'aggAi'>;
type ProfileAggregateSeeds = Pick<Fixtures, 'aggBookSource' | 'aggProfile'>;

async function seedRuleResources(
  request: APIRequestContext,
  prefix: string,
): Promise<ResourceSeeds> {
  // 资源不再提交 accessToken：公开链接与访问密钥只由聚合创建。
  const ruleProxy = await createResource(request, {
    name: `${prefix}代理规则`,
    slug: `${prefix.toLowerCase()}rule-proxy`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r1.example.com,PROXY\nDOMAIN,r1-direct.example,DIRECT\n',
    enabled: true,
  });

  const ruleReplace = await createResource(request, {
    name: `${prefix}净化规则`,
    slug: `${prefix.toLowerCase()}rule-replace`,
    kind: 'rules',
    ruleType: 'replace',
    content:
      '[{"id":1,"name":"R1-T-替换","pattern":"r1-example","replacement":"r1-replaced","isRegex":false,"enable":true}]',
    enabled: true,
  });

  const tvbox = await createResource(request, {
    name: `${prefix}TVBox源`,
    slug: `${prefix.toLowerCase()}tvbox`,
    kind: 'tvbox_json',
    content: '{"sites":[],"lives":[]}',
    enabled: true,
  });
  return { ruleProxy, ruleReplace, tvbox };
}

async function seedBookSource(
  request: APIRequestContext,
  prefix: string,
): Promise<ResourceFixture> {
  return createResource(request, {
    name: `${prefix}书源合集`,
    slug: `${prefix.toLowerCase()}book-source`,
    kind: 'legado_book_source',
    content: JSON.stringify([
      {
        bookSourceName: `${prefix}书源`,
        bookSourceUrl: 'https://example.com/r1-source',
        bookSourceGroup: prefix,
        searchUrl: '/search?q=',
        ruleSearch: { bookList: '.result' },
        ruleExplore: { bookList: '.result' },
        ruleBookInfo: { name: '.name' },
        ruleToc: { chapterList: '.chapter' },
        ruleContent: { content: '.content' },
      },
    ]),
    enabled: true,
  });
}

async function seedOtherResources(
  request: APIRequestContext,
  prefix: string,
): Promise<Omit<OtherResourceSeeds, 'bookSource'>> {
  const opml = await createResource(request, {
    name: `${prefix}OPML清单`,
    slug: `${prefix.toLowerCase()}opml`,
    kind: 'opml',
    content: JSON.stringify({
      version: 1,
      title: `${prefix}OPML`,
      feeds: [{ title: `${prefix}feed`, xmlUrl: 'https://example.com/feed.xml' }],
    }),
    enabled: true,
  });

  const raw = await createResource(request, {
    name: `${prefix}其他资源`,
    slug: `${prefix.toLowerCase()}raw`,
    kind: 'raw',
    content: 'R1-T raw payload\n',
    enabled: true,
  });

  const aiModel = await createResource(request, {
    name: `${prefix}AI模型`,
    slug: `${prefix.toLowerCase()}ai-model`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'r1-test-model',
      baseUrl: 'https://api.example.com/v1',
      auth: 'none',
    },
    enabled: true,
  });
  return { opml, raw, aiModel };
}

async function seedRuleAggregates(
  request: APIRequestContext,
  prefix: string,
  token: (label: string) => string,
  secrets: string[],
  resources: ResourceSeeds & Pick<OtherResourceSeeds, 'aiModel'>,
): Promise<RuleAggregateSeeds> {
  const aggRules = await createAggregate(request, {
    name: `${prefix}规则聚合`,
    slug: `${prefix.toLowerCase()}agg-rules`,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [resources.ruleProxy.id],
    accessToken: token('agg-rules'),
  });
  secrets.push(aggRules.accessToken);

  const aggTvbox = await createAggregate(request, {
    name: `${prefix}TVBox聚合`,
    slug: `${prefix.toLowerCase()}agg-tvbox`,
    kind: 'tvbox',
    config: { customResourceIds: [resources.tvbox.id] },
    accessToken: token('agg-tvbox'),
  });
  secrets.push(aggTvbox.accessToken);

  const aggAi = await createAggregate(request, {
    name: `${prefix}AI聚合`,
    slug: `${prefix.toLowerCase()}agg-ai`,
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets: [
        {
          resourceId: resources.aiModel.id,
          model: 'r1-test-model',
          type: 'chat',
          mapping: 'r1-test-model',
        },
      ],
    },
    accessToken: token('agg-ai'),
  });
  secrets.push(aggAi.accessToken);
  return { aggRules, aggTvbox, aggAi };
}

async function seedProfileAggregates(
  request: APIRequestContext,
  prefix: string,
  token: (label: string) => string,
  secrets: string[],
  resources: ResourceSeeds,
): Promise<ProfileAggregateSeeds> {
  const aggBookSource = await createAggregate(request, {
    name: `${prefix}书源聚合`,
    slug: `${prefix.toLowerCase()}agg-book`,
    kind: 'book_source',
    config: { mode: 'all' },
    accessToken: token('agg-book'),
  });
  secrets.push(aggBookSource.accessToken);

  const aggProfile = await createAggregate(request, {
    name: `${prefix}整包配置`,
    slug: `${prefix.toLowerCase()}profile`,
    kind: 'profile',
    config: {
      subscriptions: [{ name: `${prefix}主订阅`, interval: 3600 }],
      rules: [{ type: 'resource', id: resources.ruleProxy.id }],
      groups: [
        {
          name: 'PROXY',
          type: 'select',
          members: [
            { type: 'group', name: 'AUTO' },
            { type: 'builtin', name: 'DIRECT' },
          ],
        },
        { name: 'AUTO', type: 'url-test', members: [{ type: 'builtin', name: 'DIRECT' }] },
      ],
      final: 'PROXY',
    },
    accessToken: token('agg-profile'),
  });
  secrets.push(aggProfile.accessToken);
  return { aggBookSource, aggProfile };
}

async function seedMcpServerAggregation(
  request: APIRequestContext,
  prefix: string,
): Promise<{ serverId: number; aggregationId: number }> {
  const serverResponse = await request.post(`${BASE_PATH}/api/v1/mcp/servers`, {
    data: {
      name: `${prefix}MCP服务`,
      slug: `${prefix.toLowerCase()}mcp`,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      directEnabled: true,
      timeout: 2,
      env: [{ key: 'R1_T_ENV', value: 'r1-test-env-value' }],
      headers: [{ key: 'X-R1-Token', value: 'r1-test-header-value' }],
    },
  });
  await expectJsonStatus(serverResponse, 201);
  const server = (await serverResponse.json()) as { data: { server: { id: number } } };

  const aggResponse = await request.post(`${BASE_PATH}/api/v1/mcp/aggregations`, {
    data: { name: `${prefix}MCP聚合`, slug: `${prefix.toLowerCase()}mcp-agg` },
  });
  await expectJsonStatus(aggResponse, 201);
  const aggregation = (await aggResponse.json()) as { data: { aggregation: { id: number } } };
  return { serverId: server.data.server.id, aggregationId: aggregation.data.aggregation.id };
}

async function seedMcpMemberToken(
  request: APIRequestContext,
  prefix: string,
  aggregationId: number,
  serverId: number,
  secrets: string[],
): Promise<{ memberId: number; tokenId: number }> {
  const memberResponse = await request.post(
    `${BASE_PATH}/api/v1/mcp/aggregations/${aggregationId}/servers`,
    {
      data: {
        name: `${prefix}MCP成员`,
        slug: `${prefix.toLowerCase()}mcp-member`,
        transport: 'http',
        url: 'http://127.0.0.1:9/mcp',
        allowPrivate: true,
        timeout: 2,
      },
    },
  );
  await expectJsonStatus(memberResponse, 201);
  const member = (await memberResponse.json()) as { data: { server: { id: number } } };

  const tokenResponse = await request.post(`${BASE_PATH}/api/v1/mcp/servers/${serverId}/tokens`, {
    data: { name: `${prefix}Token`, profile: 'readonly' },
  });
  await expectJsonStatus(tokenResponse, 201);
  const tokenPayload = (await tokenResponse.json()) as {
    data: { plaintext: string; item: { id: number } };
  };
  secrets.push(tokenPayload.data.plaintext);
  return { memberId: member.data.server.id, tokenId: tokenPayload.data.item.id };
}

async function seedChannel(request: APIRequestContext, prefix: string): Promise<ChannelFixture> {
  const channelResponse = await request.post(`${BASE_PATH}/api/v1/notification-channels`, {
    data: {
      name: `${prefix}通知渠道`,
      type: 'webhook',
      enabled: true,
      events: ['source_sync_failed'],
      url: 'http://127.0.0.1:9/r1-hook',
      headerName: 'X-R1-Token',
      headerValue: 'r1-test-header-value',
      signingSecret: 'r1-test-signing-value',
    },
  });
  await expectJsonStatus(channelResponse, 201);
  const channel = (await channelResponse.json()) as { data: { channel: { id: number } } };
  return { channelId: channel.data.channel.id };
}

export async function seedFixtures(
  request: APIRequestContext,
  prefix = 'R1-T-',
): Promise<Fixtures> {
  const token = (label: string) => makeSeedToken(label);
  const secrets: string[] = [];
  const resources = await seedRuleResources(request, prefix);
  const bookSource = await seedBookSource(request, prefix);
  const other = await seedOtherResources(request, prefix);
  const aggsA = await seedRuleAggregates(request, prefix, token, secrets, {
    ...resources,
    ...other,
  });
  const aggsB = await seedProfileAggregates(request, prefix, token, secrets, resources);
  const mcpBase = await seedMcpServerAggregation(request, prefix);
  const mcpExtra = await seedMcpMemberToken(
    request,
    prefix,
    mcpBase.aggregationId,
    mcpBase.serverId,
    secrets,
  );
  const contact = await seedChannel(request, prefix);
  return {
    prefix,
    ...resources,
    bookSource,
    ...other,
    ...aggsA,
    ...aggsB,
    mcp: { ...mcpBase, ...mcpExtra },
    channel: contact,
    secrets,
  };
}

/** ETag 写接口删除：先读当前 revision，再带 If-Match 删除（404 容忍）。 */
export async function deleteEntity(
  request: APIRequestContext,
  url: string,
): Promise<{ status: number }> {
  const detail = await request.get(url);
  if (detail.status() === 404) return { status: 404 };
  const payload = (await detail.json().catch(() => null)) as {
    data?: { revision?: number };
  } | null;
  const revision = Number(payload?.data?.revision);
  const response = await request.delete(url, {
    headers: {
      'If-Match': `"rev-${Number.isSafeInteger(revision) && revision > 0 ? revision : 1}"`,
    },
  });
  return { status: response.status() };
}

/** 清理测试自建对象；只删 R1-T- 前缀对象，任何 404 容忍。 */
export async function cleanupFixtures(
  request: APIRequestContext,
  fixtures: Fixtures,
): Promise<string[]> {
  const leftovers: string[] = [];
  const remove = async (method: 'delete', url: string) => {
    const response = await request[method](url);
    if (![200, 204, 404].includes(response.status())) {
      leftovers.push(`${url} → ${response.status()}`);
    }
  };
  /** ETag 写接口清理：先读当前 revision，再带 If-Match 删除。 */
  const removeEntity = async (url: string) => {
    const detail = await request.get(url);
    if (detail.status() === 404) return;
    const payload = (await detail.json().catch(() => null)) as {
      data?: { revision?: number };
    } | null;
    const revision = Number(payload?.data?.revision);
    const response = await request.delete(url, {
      headers: {
        'If-Match': `"rev-${Number.isSafeInteger(revision) && revision > 0 ? revision : 1}"`,
      },
    });
    if (![200, 204, 404].includes(response.status())) {
      leftovers.push(`${url} → ${response.status()}`);
    }
  };

  await remove('delete', `${BASE_PATH}/api/v1/notification-channels/${fixtures.channel.channelId}`);
  await remove('delete', `${BASE_PATH}/api/v1/mcp/tokens/${fixtures.mcp.tokenId}`);
  await remove(
    'delete',
    `${BASE_PATH}/api/v1/mcp/aggregations/${fixtures.mcp.aggregationId}?confirm=true`,
  );
  await remove('delete', `${BASE_PATH}/api/v1/mcp/servers/${fixtures.mcp.serverId}`);
  for (const aggregate of [
    fixtures.aggProfile,
    fixtures.aggAi,
    fixtures.aggBookSource,
    fixtures.aggTvbox,
    fixtures.aggRules,
  ]) {
    await removeEntity(`${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
  }
  for (const resource of [
    fixtures.aiModel,
    fixtures.raw,
    fixtures.opml,
    fixtures.bookSource,
    fixtures.tvbox,
    fixtures.ruleReplace,
    fixtures.ruleProxy,
  ]) {
    await removeEntity(`${BASE_PATH}/api/v1/resources/${resource.id}`);
  }
  return leftovers;
}

/** 断言列表里不再残留本前缀对象。 */
export async function expectNoFixtureResidue(
  request: APIRequestContext,
  prefix: string,
): Promise<void> {
  const resources = await request.get(`${BASE_PATH}/api/v1/resources`);
  const resourceText = await resources.text();
  expect(resourceText, `资源列表不应残留 ${prefix}`).not.toContain(prefix);
  const aggregates = await request.get(`${BASE_PATH}/api/v1/aggregates`);
  const aggregateText = await aggregates.text();
  expect(aggregateText, `聚合列表不应残留 ${prefix}`).not.toContain(prefix);
  const servers = await request.get(`${BASE_PATH}/api/v1/mcp/servers`);
  const serverText = await servers.text();
  expect(serverText, `MCP 列表不应残留 ${prefix}`).not.toContain(prefix);
}

export function themeInitScript(theme: 'dark' | 'light'): string {
  return `
    try {
      localStorage.setItem('subdeck:theme', '${theme}');
    } catch (error) {
      /* 页面可能尚未获得源；忽略。 */
    }
  `;
}

/**
 * 截图默认掩码选择器：与 manifest 记录保持同一来源。
 * `[data-private]` 是预留标记（当前应用不渲染明文密钥，命中 0 个元素时 Playwright 正常跳过）；
 * `input[type="password"]` 覆盖登录与密码/密钥输入框，截图时由 Playwright 实际涂抹。
 */
export const DEFAULT_MASK_SELECTORS = ['[data-private]', 'input[type="password"]'] as const;

export interface ShotMeta {
  group: string;
  theme: 'dark' | 'light';
  viewport: { width: number; height: number };
  route: string;
  fixture: string;
  browserVersion: string;
  masks?: string[];
  note?: string;
}

export function ensureVisualDir(): void {
  fs.mkdirSync(VISUAL_DIR, { recursive: true });
}

function gitHead(): { commit: string; dirty: boolean } {
  try {
    const cwd = path.resolve(import.meta.dirname, '..', '..');
    const commit = execSync('git rev-parse HEAD', { cwd, encoding: 'utf8' }).trim();
    const status = execSync('git status --porcelain', { cwd, encoding: 'utf8' });
    return { commit, dirty: status.trim().length > 0 };
  } catch {
    return { commit: 'unknown', dirty: true };
  }
}

export function readManifest(): Record<string, unknown> {
  const manifestPath = path.join(VISUAL_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    const head = gitHead();
    return {
      task: VISUAL_TASK,
      commit: head.commit,
      worktreeDirty: head.dirty,
      generatedAt: new Date().toISOString(),
      maskSelectors: [...DEFAULT_MASK_SELECTORS],
      entries: [],
    };
  }
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
}

export async function captureShot(page: Page, meta: ShotMeta, name: string): Promise<void> {
  ensureVisualDir();
  const file = `${name}.png`;
  const fullPath = path.join(VISUAL_DIR, file);
  // manifest 记录与实际传给 screenshot 的是同一份 selector 列表；
  // mask 必须真正生效，不能只写元数据。
  const maskSelectors = meta.masks ?? [...DEFAULT_MASK_SELECTORS];
  const mask = maskSelectors.map((selector) => page.locator(selector));
  await page.screenshot({ path: fullPath, fullPage: true, mask });
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
  withManifestLock(() => appendManifestEntry(fullPath, meta, maskSelectors, sha256));
}

/*
 * manifest.json 是读改写：多个 Playwright worker（workers>1）同时截图会互相覆盖条目。
 * 用 O_EXCL 锁文件串行化读改写，并先写临时文件再 rename，避免读到半截 JSON。
 * 锁超过 30s 视为上一个进程异常退出遗留，强制回收。
 */
function withManifestLock(fn: () => void): void {
  const lock = path.join(VISUAL_DIR, 'manifest.json.lock');
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() > deadline) fs.rmSync(lock, { force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function appendManifestEntry(
  fullPath: string,
  meta: ShotMeta,
  maskSelectors: string[],
  sha256: string,
): void {
  const manifest = readManifest();
  const entries = (manifest.entries as Record<string, unknown>[]) ?? [];
  const relative = path.relative(path.resolve(import.meta.dirname, '..', '..'), fullPath);
  // 同一文件重拍时覆盖旧条目，避免重复跑 e2e 后 manifest 条目数翻倍、与 PNG 数量不一致。
  const next = entries.filter((entry) => entry.file !== relative);
  next.push({
    file: relative,
    group: meta.group,
    theme: meta.theme,
    viewport: meta.viewport,
    route: meta.route,
    fixture: meta.fixture,
    browser: 'chromium',
    browserVersion: meta.browserVersion,
    masks: maskSelectors,
    sha256,
    note: meta.note ?? '',
    capturedAt: new Date().toISOString(),
  });
  manifest.entries = next;
  const target = path.join(VISUAL_DIR, 'manifest.json');
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(tmp, target);
}

export async function browserVersion(browser: Browser): Promise<string> {
  return browser.version();
}

export interface LeakScanResult {
  hits: string[];
}

/** 扫描 DOM、URL、storage、console 日志中的敏感值；只返回位置，不返回值。 */
export async function scanSecrets(page: Page, secrets: string[]): Promise<LeakScanResult> {
  const needles = secrets.filter((value) => value && value.length >= 6);
  const result = await page.evaluate(async (list) => {
    const hits: string[] = [];
    const check = (where: string, text: string | null | undefined) => {
      if (!text) return;
      for (const value of list) {
        if (text.includes(value)) hits.push(where);
      }
    };
    const html = document.documentElement.outerHTML;
    check('DOM 文本/属性', html);
    check('当前 URL', location.href);
    for (const storage of [localStorage, sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) ?? '';
        check(`storage:${key}`, storage.getItem(key));
      }
    }
    // 02 §9.5 安全第 2 项要求 IndexedDB 同样无密钥。
    if (typeof indexedDB.databases === 'function') {
      const infos = await indexedDB.databases();
      for (const info of infos) {
        if (!info.name) continue;
        const db = await new Promise<IDBDatabase | null>((resolve) => {
          const request = indexedDB.open(info.name as string);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
        });
        if (!db) continue;
        try {
          for (const storeName of Array.from(db.objectStoreNames)) {
            const values = await new Promise<unknown[]>((resolve) => {
              const request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
              request.onsuccess = () => resolve(request.result as unknown[]);
              request.onerror = () => resolve([]);
            });
            let serialized = '';
            try {
              serialized = JSON.stringify(values);
            } catch {
              serialized = '';
            }
            check(`indexedDB:${info.name}/${storeName}`, serialized);
          }
        } finally {
          db.close();
        }
      }
    }
    check('document.title', document.title);
    return hits;
  }, needles);
  return { hits: result };
}

export async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(overflow, '页面级横向溢出 应 <= 1px').toBeLessThanOrEqual(1);
}

/**
 * 2.6.3 固定壳：外层（documentElement/body/window）不得产生纵向滚动；
 * 任何滚动只发生在内容框内部。
 */
export async function expectNoOuterScroll(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      docScrollHeight: root.scrollHeight,
      docClientHeight: root.clientHeight,
      bodyScrollHeight: document.body.scrollHeight,
      bodyClientHeight: document.body.clientHeight,
      scrollY: window.scrollY,
    };
  });
  expect(metrics.docScrollHeight, 'documentElement 无纵向滚动').toBeLessThanOrEqual(
    metrics.docClientHeight + 1,
  );
  expect(metrics.bodyScrollHeight, 'body 无纵向溢出').toBeLessThanOrEqual(
    metrics.bodyClientHeight + 1,
  );
  expect(metrics.scrollY, 'window.scrollY 恒为 0').toBe(0);
}

/** 框内唯一滚动容器：滚动到指定位置（数字）或底部（'bottom'），返回实际 scrollTop。 */
export async function scrollShellTo(page: Page, top: number | 'bottom'): Promise<number> {
  return page.evaluate((value) => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    if (!scroller) throw new Error('缺少 shell-content-scroll');
    scroller.scrollTop = value === 'bottom' ? scroller.scrollHeight : Number(value);
    return scroller.scrollTop;
  }, top);
}

export interface ContentFrameMetrics {
  count: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  /** 内容内缘（border box 去掉 border + padding）。 */
  contentLeft: number;
  contentRight: number;
  contentTop: number;
  contentBottom: number;
  borderLeft: number;
  borderTop: number;
  paddingLeft: number;
  paddingTop: number;
  marginLeft: number;
  marginBottom: number;
  radius: number;
  blur: string;
  overflow: string;
  maxWidth: string;
  boxShadow: string;
  background: string;
  mainTop: number;
  mainBottom: number;
  mainOverflowY: string;
  sidebarLeft: number | null;
  sidebarTop: number | null;
  sidebarBottom: number | null;
  scrollWidth: number;
  clientWidth: number;
  /** 2.6.3 框内唯一纵向滚动容器（缺失为 null）。 */
  scrollerCount: number;
  scrollerTop: number | null;
  scrollerBottom: number | null;
  scrollerLeft: number | null;
  scrollerRight: number | null;
  scrollerScrollTop: number | null;
  scrollerScrollHeight: number | null;
  scrollerClientHeight: number | null;
  scrollerClientWidth: number | null;
  scrollerOverflowY: string | null;
  scrollerOverflowX: string | null;
  scrollerScrollbarWidth: string | null;
  scrollerScrollbarGutter: string | null;
  /** 外层滚动（documentElement/body/window）。 */
  outerScrollHeight: number;
  outerClientHeight: number;
  bodyScrollHeight: number;
  bodyClientHeight: number;
  windowScrollY: number;
}

type FrameGeometryMetrics = Pick<
  ContentFrameMetrics,
  | 'count'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'width'
  | 'height'
  | 'contentLeft'
  | 'contentRight'
  | 'contentTop'
  | 'contentBottom'
  | 'borderLeft'
  | 'borderTop'
  | 'paddingLeft'
  | 'paddingTop'
  | 'marginLeft'
  | 'marginBottom'
  | 'radius'
  | 'blur'
  | 'overflow'
  | 'maxWidth'
  | 'boxShadow'
  | 'background'
  | 'mainTop'
  | 'mainBottom'
  | 'mainOverflowY'
  | 'sidebarLeft'
  | 'sidebarTop'
  | 'sidebarBottom'
  | 'scrollWidth'
  | 'clientWidth'
>;

type ScrollMetrics = Pick<
  ContentFrameMetrics,
  | 'scrollerCount'
  | 'scrollerTop'
  | 'scrollerBottom'
  | 'scrollerLeft'
  | 'scrollerRight'
  | 'scrollerScrollTop'
  | 'scrollerScrollHeight'
  | 'scrollerClientHeight'
  | 'scrollerClientWidth'
  | 'scrollerOverflowY'
  | 'scrollerOverflowX'
  | 'scrollerScrollbarWidth'
  | 'scrollerScrollbarGutter'
  | 'outerScrollHeight'
  | 'outerClientHeight'
  | 'bodyScrollHeight'
  | 'bodyClientHeight'
  | 'windowScrollY'
>;

/** 读内容框 border box、内边距换算的内容内缘、main 与侧栏卡四边、页面级横向溢出。 */
async function readFrameGeometry(page: Page): Promise<FrameGeometryMetrics> {
  return page.evaluate(() => {
    const frames = document.querySelectorAll<HTMLElement>('[data-testid="shell-content-frame"]');
    const frame = frames[0];
    if (!frame) throw new Error('缺少 shell-content-frame');
    const rect = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const px = (value: string) => Number.parseFloat(value) || 0;
    const borderLeft = px(style.borderLeftWidth);
    const borderTop = px(style.borderTopWidth);
    const paddingLeft = px(style.paddingLeft);
    const paddingTop = px(style.paddingTop);
    const main = document.querySelector('main');
    const mainRect = main?.getBoundingClientRect();
    const sidebar = document.querySelector<HTMLElement>('[data-testid="shell-sidebar"]');
    const sidebarRect = sidebar?.getBoundingClientRect();
    const sidebarVisible = Boolean(sidebarRect && sidebarRect.width > 0);
    return {
      count: frames.length,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      contentLeft: rect.left + borderLeft + paddingLeft,
      contentRight: rect.right - px(style.borderRightWidth) - px(style.paddingRight),
      contentTop: rect.top + borderTop + paddingTop,
      contentBottom: rect.bottom - px(style.borderBottomWidth) - px(style.paddingBottom),
      borderLeft,
      borderTop,
      paddingLeft,
      paddingTop,
      marginLeft: px(style.marginLeft),
      marginBottom: px(style.marginBottom),
      radius: Number.parseFloat(style.borderTopLeftRadius),
      blur: style.backdropFilter,
      overflow: style.overflow,
      maxWidth: style.maxWidth,
      boxShadow: style.boxShadow,
      background: style.backgroundColor,
      mainTop: mainRect?.top ?? Number.NaN,
      mainBottom: mainRect?.bottom ?? Number.NaN,
      mainOverflowY: main ? getComputedStyle(main).overflowY : 'missing',
      sidebarLeft: sidebarVisible ? (sidebarRect?.left ?? null) : null,
      sidebarTop: sidebarVisible ? (sidebarRect?.top ?? null) : null,
      sidebarBottom: sidebarVisible ? (sidebarRect?.bottom ?? null) : null,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
}

/** 读框内唯一滚动容器的几何/滚动属性与外层（documentElement/body/window）滚动。 */
async function readScrollMetrics(page: Page): Promise<ScrollMetrics> {
  return page.evaluate(() => {
    const scrollers = document.querySelectorAll<HTMLElement>(
      '[data-testid="shell-content-scroll"]',
    );
    const scroller = scrollers[0];
    const rect = scroller?.getBoundingClientRect();
    const style = scroller ? getComputedStyle(scroller) : null;
    const root = document.documentElement;
    return {
      scrollerCount: scrollers.length,
      scrollerTop: rect?.top ?? null,
      scrollerBottom: rect?.bottom ?? null,
      scrollerLeft: rect?.left ?? null,
      scrollerRight: rect?.right ?? null,
      scrollerScrollTop: scroller?.scrollTop ?? null,
      scrollerScrollHeight: scroller?.scrollHeight ?? null,
      scrollerClientHeight: scroller?.clientHeight ?? null,
      scrollerClientWidth: scroller?.clientWidth ?? null,
      scrollerOverflowY: style?.overflowY ?? null,
      scrollerOverflowX: style?.overflowX ?? null,
      scrollerScrollbarWidth: style?.scrollbarWidth ?? null,
      scrollerScrollbarGutter: style?.scrollbarGutter ?? null,
      outerScrollHeight: root.scrollHeight,
      outerClientHeight: root.clientHeight,
      bodyScrollHeight: document.body.scrollHeight,
      bodyClientHeight: document.body.clientHeight,
      windowScrollY: window.scrollY,
    };
  });
}

/**
 * 2.6.6/2.6.3 内容列框几何/材质与框内滚动容器快照；隐藏的侧栏返回 null。
 */
export async function readContentFrame(page: Page): Promise<ContentFrameMetrics> {
  const geometry = await readFrameGeometry(page);
  const scroll = await readScrollMetrics(page);
  return { ...geometry, ...scroll };
}

export function hashOfUrl(page: Page): Promise<string> {
  return page.evaluate(() => location.hash);
}

export function storageKey(page: Page, key: string): Promise<string | null> {
  return page.evaluate((name) => localStorage.getItem(name), key);
}
