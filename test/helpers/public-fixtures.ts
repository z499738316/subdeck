// 公开端点测试夹具：通过管理 API 在临时实例内创建确定性的资源/聚合；家庭状态页已下线。
// 只使用合成内容，不含真实订阅地址、书源或密钥；Sub-Store 数据由本机桩引擎提供。
import assert from 'node:assert/strict';

export const PUBLIC_TOKEN = 'public-token-0123456789';
export const PUBLIC_BASE = 'https://public.example';
export const SUB_SOURCE = 'sub-source-a';
export const PROFILE_PROXY_LINE =
  '- {"name":"node-a","type":"ss","server":"1.2.3.4","port":443,"cipher":"aes-128-gcm","password":"synthetic"}';

type FixtureRow = { id: number; slug?: string };

type FixturePayload = {
  resource?: FixtureRow;
  aggregate?: FixtureRow;
  [key: string]: unknown;
};

type FixtureBody = {
  data?: FixturePayload;
  resource?: FixtureRow;
  aggregate?: FixtureRow;
  [key: string]: unknown;
};

type FixtureHttpResult = {
  status: number;
  text: string;
  body: FixtureBody;
  [key: string]: unknown;
};

type FixtureRequestOptions = { method?: string; body?: unknown };

type FixtureInstance = {
  request(pathname: string, options?: FixtureRequestOptions): Promise<FixtureHttpResult>;
};

type PublicStub = {
  state: {
    subscriptions?: unknown;
    downloadBody?: string;
    [key: string]: unknown;
  };
};

type SeedPublicFixturesResult = {
  statusToken: string;
  resources: {
    ruleProxy: FixtureRow;
    ruleReplace: FixtureRow;
    ruleToc: FixtureRow;
    ruleToken: FixtureRow;
    ruleDisabled: FixtureRow;
    tvboxResource: FixtureRow;
    bookResource: FixtureRow;
    opmlResource: FixtureRow;
    rawResource: FixtureRow;
    rawToken: FixtureRow;
    rawDisabled: FixtureRow;
  };
  aggregates: {
    rulesProxyAgg: FixtureRow;
    rulesReplaceAgg: FixtureRow;
    rulesTocAgg: FixtureRow;
    subOpen: FixtureRow;
    subToken: FixtureRow;
    subDisabled: FixtureRow;
    tvboxAgg: FixtureRow;
    bookAgg: FixtureRow;
    profileAgg: FixtureRow;
  };
};

/**
 * 管理 API 兼容请求：3.0 入口只暴露 /api/v1；parity 基线 worktree 仍是旧 /api。
 * 仅用于夹具播种，优先新路径，404 时回退旧路径；返回值统一解出 `data` 包裹。
 */
async function requestCompat(
  instance: FixtureInstance,
  pathV1: string,
  pathLegacy: string,
  options: FixtureRequestOptions,
): Promise<{ result: FixtureHttpResult; payload: FixturePayload | FixtureBody }> {
  const result = await instance.request(pathV1, options);
  if (result.status !== 404) return { result, payload: result.body?.data ?? result.body };
  const legacy = await instance.request(pathLegacy, options);
  return { result: legacy, payload: legacy.body?.data ?? legacy.body };
}

async function createResource(
  instance: FixtureInstance,
  body: Record<string, unknown>,
): Promise<FixtureRow> {
  const { result, payload } = await requestCompat(instance, '/api/v1/resources', '/api/resources', {
    method: 'POST',
    body,
  });
  assert.equal(result.status, 201, result.text);
  assert.ok(payload.resource);
  return payload.resource;
}

async function createAggregate(
  instance: FixtureInstance,
  body: Record<string, unknown>,
): Promise<FixtureRow> {
  const { result, payload } = await requestCompat(
    instance,
    '/api/v1/aggregates',
    '/api/aggregates',
    { method: 'POST', body },
  );
  assert.equal(result.status, 201, result.text);
  assert.ok(payload.aggregate);
  return payload.aggregate;
}

async function seedSettings(instance: FixtureInstance): Promise<string> {
  const { result } = await requestCompat(instance, '/api/v1/settings', '/api/settings', {
    method: 'PUT',
    body: { publicBaseUrl: PUBLIC_BASE },
  });
  assert.equal(result.status, 200, result.text);
  return '';
}

async function seedRuleResources(instance: FixtureInstance): Promise<{
  ruleProxy: FixtureRow;
  ruleReplace: FixtureRow;
  ruleToc: FixtureRow;
  ruleToken: FixtureRow;
  ruleDisabled: FixtureRow;
}> {
  const ruleProxy = await createResource(instance, {
    name: '合成代理规则',
    slug: 'rule-proxy-res',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,alpha.example,PROXY\nDOMAIN,beta.example,DIRECT\n',
  });
  const ruleReplace = await createResource(instance, {
    name: '合成净化规则',
    slug: 'rule-replace-res',
    kind: 'rules',
    ruleType: 'replace',
    content: JSON.stringify([{ name: 'replace-a', pattern: 'a+', replacement: 'b' }]),
  });
  const ruleToc = await createResource(instance, {
    name: '合成目录规则',
    slug: 'rule-toc-res',
    kind: 'rules',
    ruleType: 'toc',
    content: JSON.stringify([{ name: 'toc-a', rule: '<div class="chapter">' }]),
  });
  const ruleToken = await createResource(instance, {
    name: '合成加密规则',
    slug: 'rule-token-res',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,token.example,PROXY\n',
  });
  const ruleDisabled = await createResource(instance, {
    name: '合成停用规则',
    slug: 'rule-disabled-res',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,disabled.example,PROXY\n',
    enabled: false,
  });
  return { ruleProxy, ruleReplace, ruleToc, ruleToken, ruleDisabled };
}

async function seedContentResources(instance: FixtureInstance): Promise<{
  tvboxResource: FixtureRow;
  bookResource: FixtureRow;
  opmlResource: FixtureRow;
}> {
  const tvboxResource = await createResource(instance, {
    name: '合成 TVBox 源',
    slug: 'tvbox-res',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ key: 'site-a', name: 'Site A', type: 1, api: 'https://tvbox.example/api.php' }],
      lives: [],
      urls: [],
    }),
  });
  const bookResource = await createResource(instance, {
    name: '合成书源',
    slug: 'book-res',
    kind: 'legado_book_source',
    content: JSON.stringify([
      {
        bookSourceName: 'Source A',
        bookSourceUrl: 'https://book.example/a',
        bookSourceGroup: 'synthetic',
        enabled: true,
      },
    ]),
  });
  const opmlResource = await createResource(instance, {
    name: '合成 OPML',
    slug: 'opml-res',
    kind: 'opml',
    content: JSON.stringify({
      version: 1,
      title: '合成订阅',
      feeds: [{ title: 'Feed A', xmlUrl: 'https://feed.example/a.xml' }],
    }),
  });
  return { tvboxResource, bookResource, opmlResource };
}

async function seedRawResources(instance: FixtureInstance): Promise<{
  rawResource: FixtureRow;
  rawToken: FixtureRow;
  rawDisabled: FixtureRow;
}> {
  const rawResource = await createResource(instance, {
    name: '合成原始资源',
    slug: 'raw-res',
    kind: 'raw',
    content: 'synthetic raw content\n',
  });
  const rawToken = await createResource(instance, {
    name: '合成加密原始资源',
    slug: 'raw-token',
    kind: 'raw',
    content: 'synthetic secret content\n',
  });
  const rawDisabled = await createResource(instance, {
    name: '合成停用资源',
    slug: 'raw-disabled',
    kind: 'raw',
    content: 'disabled content\n',
    enabled: false,
  });
  return { rawResource, rawToken, rawDisabled };
}

async function seedRulesAggregates(
  instance: FixtureInstance,
  {
    ruleProxy,
    ruleReplace,
    ruleToc,
  }: { ruleProxy: FixtureRow; ruleReplace: FixtureRow; ruleToc: FixtureRow },
): Promise<{ rulesProxyAgg: FixtureRow; rulesReplaceAgg: FixtureRow; rulesTocAgg: FixtureRow }> {
  const rulesProxyAgg = await createAggregate(instance, {
    name: '合成代理规则聚合',
    slug: 'rules-proxy-agg',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleProxy.id],
  });
  const rulesReplaceAgg = await createAggregate(instance, {
    name: '合成净化规则聚合',
    slug: 'rules-replace-agg',
    kind: 'rules',
    config: { ruleType: 'replace' },
    ruleIds: [ruleReplace.id],
  });
  const rulesTocAgg = await createAggregate(instance, {
    name: '合成目录规则聚合',
    slug: 'rules-toc-agg',
    kind: 'rules',
    config: { ruleType: 'toc' },
    ruleIds: [ruleToc.id],
  });
  return { rulesProxyAgg, rulesReplaceAgg, rulesTocAgg };
}

async function seedSubstoreAggregates(instance: FixtureInstance): Promise<{
  subOpen: FixtureRow;
  subToken: FixtureRow;
  subDisabled: FixtureRow;
}> {
  const subOpen = await createAggregate(instance, {
    name: '合成开放订阅',
    slug: 'sub-open',
    kind: 'substore',
    subscriptions: [SUB_SOURCE],
  });
  const subToken = await createAggregate(instance, {
    name: '合成密钥订阅',
    slug: 'sub-token',
    kind: 'substore',
    subscriptions: [SUB_SOURCE],
    accessToken: PUBLIC_TOKEN,
  });
  const subDisabled = await createAggregate(instance, {
    name: '合成停用订阅',
    slug: 'sub-disabled',
    kind: 'substore',
    subscriptions: [SUB_SOURCE],
    enabled: false,
  });
  return { subOpen, subToken, subDisabled };
}

async function seedContentAggregates(
  instance: FixtureInstance,
  { tvboxResource }: { tvboxResource: FixtureRow },
): Promise<{ tvboxAgg: FixtureRow; bookAgg: FixtureRow }> {
  const tvboxAgg = await createAggregate(instance, {
    name: '合成 TVBox 聚合',
    slug: 'tvbox-agg',
    kind: 'tvbox',
    config: { customResourceIds: [tvboxResource.id] },
  });
  const bookAgg = await createAggregate(instance, {
    name: '合成书源聚合',
    slug: 'book-agg',
    kind: 'book_source',
    config: { mode: 'all' },
  });
  return { tvboxAgg, bookAgg };
}

async function seedProfileAggregate(
  instance: FixtureInstance,
  ruleProxyId: number,
): Promise<FixtureRow> {
  return createAggregate(instance, {
    name: '合成整包',
    slug: 'profile-agg',
    kind: 'profile',
    accessToken: PUBLIC_TOKEN,
    config: {
      subscriptions: [SUB_SOURCE],
      rules: [{ type: 'resource', id: ruleProxyId, interval: 86400 }],
      groups: [
        {
          name: 'PROXY',
          type: 'select',
          members: [
            { type: 'subscription', name: SUB_SOURCE },
            { type: 'builtin', name: 'DIRECT' },
          ],
        },
      ],
      final: 'PROXY',
    },
  });
}

/**
 * 写入公开端点夹具。调用前需已完成管理员登录。
 * 返回 slug/token 等断言所需信息；stub 的下载内容按被测格式保持稳定。
 */
export async function seedPublicFixtures(
  instance: FixtureInstance,
  stub: PublicStub,
): Promise<SeedPublicFixturesResult> {
  stub.state.subscriptions = [
    { name: SUB_SOURCE, source: 'remote', url: 'https://upstream.example/synthetic' },
  ];
  stub.state.downloadBody = `proxies:\n${PROFILE_PROXY_LINE}\n`;

  const statusToken = await seedSettings(instance);
  const rules = await seedRuleResources(instance);
  const content = await seedContentResources(instance);
  const raw = await seedRawResources(instance);
  return {
    statusToken,
    resources: { ...rules, ...content, ...raw },
    aggregates: {
      ...(await seedRulesAggregates(instance, rules)),
      ...(await seedSubstoreAggregates(instance)),
      ...(await seedContentAggregates(instance, content)),
      profileAgg: await seedProfileAggregate(instance, rules.ruleProxy.id),
    },
  };
}
