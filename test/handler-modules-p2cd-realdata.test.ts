import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test, { after, before } from 'node:test';
import {
  REALTEST_DIR_ENV,
  assertExpectedMaster,
  realtestDirFromEnv,
  startRealCopyInstance,
} from './helpers/realtest-instance.ts';

/*
 * AC-04 真实 P0 副本只读与隔离测试。
 *
 * 只对临时副本做写操作，对象统一使用 p2cd-<hex>- 前缀；真实对象只做
 * 详情/版本/关系断言。真实字段只比较 SHA256；失败消息只包含路由、状态码、
 * 错误码与 JSON 字段路径，不输出任何真实名称、URL、Token、Key、内容或 header 值。
 */

type MasterSnapshot = {
  dbBytes: number;
  dbSha256: string;
  dbMtimeMs: number;
  keySha256: string;
  keyBytes: number;
  keyMtimeMs: number;
};

type Counts = {
  resources: number;
  visibleResources: number;
  aggregates: number;
  resourceVersions: number;
  aggregateVersions: number;
  settings: number;
  [key: string]: number;
};

type InitialCounts = Counts & { visibleAggregates: number };

type Isolation = {
  resources: { updated: number; autoUpdateEnabledAfter: number };
  notificationChannels: {
    status: string;
    total: number;
    updated: number;
    enabledAfter: number;
  };
  familyServices: { total: number; writes: number };
};

type QueryRow = {
  n: number;
  id: number;
  slug: string;
  name: string;
  kind: string;
  hidden?: number;
  config?: string;
};

type ApiItem = { id: number };

type ApiBody = {
  error?: { code?: string };
  page: number;
  pageSize: number;
  total: number;
  items: ApiItem[];
  hasMore: boolean;
  resource: { id: number; slug: string; kind: string };
  aggregate: { id: number; revision: number; enabled: boolean; config: { final: string } };
  tokensMasked: boolean;
  from: { id: number };
  to: { id: number };
};

type ApiResponse = {
  status: number;
  headers: Record<string, string>;
  buffer: { length: number };
  text: string;
  body: ApiBody;
};

type RealInstance = {
  dataDir: string;
  query: {
    get(sql: string, params?: unknown[]): QueryRow;
    all(sql: string, params?: unknown[]): QueryRow[];
  };
  request(pathname: string, options?: { method?: string; body?: unknown }): Promise<ApiResponse>;
};

type RealCopy = {
  masterDir: string;
  masterBefore: MasterSnapshot;
  initialCounts: Counts;
  isolation: Isolation;
  adminUsername: string;
  instance: RealInstance;
  dispose(): Promise<{ netAttempts: number }>;
  snapshotMaster(): MasterSnapshot;
};

const masterDir = realtestDirFromEnv();
const skip = masterDir ? false : `${REALTEST_DIR_ENV} 未设置（测试阶段必须设置并 0 skip）`;
const prefix = `p2cd-${crypto.randomBytes(4).toString('hex')}-`;

let real: RealCopy | null = null;
let instance: RealInstance | null = null;
let initial: InitialCounts | null = null;
let tempDataDir = '';
const createdResources = new Set();
const createdAggregates = new Set();

function requireReal(): RealCopy {
  assert.ok(real, '真库副本必须已启动');
  return real;
}

function requireInstance(): RealInstance {
  assert.ok(instance, '实例必须已启动');
  return instance;
}

function requireInitial(): InitialCounts {
  assert.ok(initial, '基线计数必须已采集');
  return initial;
}

function summarize(label: string, result: ApiResponse) {
  const code = result?.body?.error?.code;
  return code
    ? `${label} status=${result.status} error.code=${code}`
    : `${label} status=${result.status}`;
}

function expectStatus(result: ApiResponse, status: number, label: string) {
  assert.equal(result.status, status, summarize(label, result));
  if (String(result.headers['content-type'] || '').startsWith('application/json')) {
    assert.equal(
      Number(result.headers['content-length']),
      result.buffer.length,
      `${label} content-length`,
    );
  }
}

function expectJson(result: ApiResponse, status: number, label: string) {
  expectStatus(result, status, label);
  assert.match(
    result.headers['content-type'] || '',
    /^application\/json; charset=utf-8$/,
    `${label} content-type`,
  );
  assert.equal(result.headers['cache-control'], 'no-store', `${label} cache-control`);
}

function realValueDigest(value: unknown) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex');
}

/** 真实字段只比较 SHA256；失败消息固定为字段路径，不包含实际值。 */
function expectSameRealValue(actual: unknown, expected: unknown, label: string) {
  assert.equal(realValueDigest(actual), realValueDigest(expected), label);
}

function dbCounts(): Counts {
  const count = (table: string) =>
    Number(requireInstance().query.get(`SELECT COUNT(*) AS n FROM ${table}`).n);
  return {
    resources: count('resources'),
    visibleResources: Number(
      requireInstance().query.get('SELECT COUNT(*) AS n FROM resources WHERE merged_into IS NULL')
        .n,
    ),
    aggregates: count('aggregates'),
    resourceVersions: count('resource_versions'),
    aggregateVersions: count('aggregate_versions'),
    settings: count('settings'),
  };
}

function expectBaseline(counts: Counts, label = '基线') {
  for (const [key, value] of Object.entries(counts)) {
    assert.equal(requireInitial()[key], value, `${label} ${key}`);
  }
}

function prefixLeftovers(): { resources: number; aggregates: number } {
  return {
    resources: Number(
      requireInstance().query.get('SELECT COUNT(*) AS n FROM resources WHERE slug LIKE ?', [
        `${prefix}%`,
      ]).n,
    ),
    aggregates: Number(
      requireInstance().query.get('SELECT COUNT(*) AS n FROM aggregates WHERE slug LIKE ?', [
        `${prefix}%`,
      ]).n,
    ),
  };
}

function rowFingerprint(id: number) {
  const row = requireInstance().query.get('SELECT * FROM resources WHERE id = ?', [id]);
  assert.ok(row, '真实资源行必须存在');
  return crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
}

async function deleteCreatedObjects(): Promise<void> {
  for (const id of [...createdAggregates]) {
    const exists = requireInstance().query.get('SELECT id FROM aggregates WHERE id = ?', [id]);
    if (!exists) continue;
    await requireInstance().request(`/api/aggregates/${id}`, { method: 'DELETE' });
    createdAggregates.delete(id);
  }
  for (const id of [...createdResources]) {
    const exists = requireInstance().query.get('SELECT id FROM resources WHERE id = ?', [id]);
    if (!exists) continue;
    await requireInstance().request(`/api/resources/${id}`, { method: 'DELETE' });
    createdResources.delete(id);
  }
}

before(async () => {
  if (!masterDir) return;
  real = (await startRealCopyInstance()) as RealCopy;
  assert.ok(real, '设置环境变量后必须能启动真库副本');
  instance = requireReal().instance;
  const counts = { ...requireReal().initialCounts, visibleAggregates: 0 };
  tempDataDir = requireInstance().dataDir;
  // 2.6.0 启动迁移：旧聚合 8 → 自动单资源聚合后 17；同 base URL 的 AI 资源合并为 1 个集群；
  // settings 写入 publish_conversion_v1 与 ai_base_url_merge_v1 各 1 行。隔离/CRUD 基线必须
  // 取迁移后的实库计数（母本预迁移形状由 requireReal().initialCounts 断言）。
  Object.assign(counts, {
    resources: dbCounts().resources,
    visibleResources: dbCounts().visibleResources,
    aggregates: dbCounts().aggregates,
    visibleAggregates: Number(
      requireInstance().query.get('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 0').n,
    ),
    settings: dbCounts().settings,
  });
  initial = counts;
});

after(async () => {
  if (!real) return;
  try {
    await deleteCreatedObjects();
    const left = prefixLeftovers();
    assert.equal(left.resources, 0, '前缀资源零残留');
    assert.equal(left.aggregates, 0, '前缀聚合零残留');
  } finally {
    const disposeEvidence = await requireReal().dispose();
    console.error(`真库副本 dispose 证据：netAttempts=${disposeEvidence.netAttempts}`);
    assert.equal(disposeEvidence.netAttempts, 0, '真库副本不得出现被阻断的网络尝试');
    assert.equal(fs.existsSync(tempDataDir), false, '临时 DATA_DIR 必须删除');
    assert.deepEqual(
      requireReal().snapshotMaster(),
      requireReal().masterBefore,
      'master DB/key SHA256、bytes、mtime 必须不变',
    );
  }
});

test('真库基线分布与 master 只读约束', { skip }, () => {
  assert.equal(requireReal().masterDir, masterDir);
  assertExpectedMaster(requireReal().masterBefore);
  assert.match(
    requireReal().masterBefore.keySha256,
    /^[0-9a-f]{64}$/,
    'secret.key 必须提供流式 SHA256 证据（不输出值）',
  );
  assert.equal(requireReal().masterBefore.keyBytes, 32);
  assert.ok(requireReal().adminUsername.length >= 3, '管理员用户名必须从临时 DB 读取');

  const counts = dbCounts();
  const autoSingle = Number(
    requireInstance().query.get("SELECT COUNT(*) AS n FROM aggregates WHERE name LIKE '% · 单资源'")
      .n,
  );
  // 20 个旧资源 + 1 个 AI 集群（fixture 中 9 个同 base URL 的 AI 资源合并）；旧资源归档不删。
  assert.equal(counts.resources, 21);
  assert.equal(
    Number(
      requireInstance().query.get(
        'SELECT COUNT(*) AS n FROM resources WHERE merged_into IS NOT NULL',
      ).n,
    ),
    9,
    '合并后归档的旧 AI 资源数',
  );
  assert.equal(counts.resourceVersions, 7);
  assert.equal(counts.aggregateVersions, 0);
  // 17 行设置 + 发布转换 marker + AI base URL 合并 marker（2.6.0 启动迁移各写 1 行）。
  assert.equal(counts.settings, 19);
  assert.equal(
    requireReal().initialCounts.aggregates,
    8,
    '母本预迁移聚合数（fixture p0-2026-11-09）',
  );
  assert.equal(autoSingle, 9, '迁移自动创建的单资源聚合数（fixture 来源）');
  assert.equal(counts.aggregates, requireReal().initialCounts.aggregates + autoSingle);
  assert.equal(requireInitial().resources, 21);
  assert.equal(requireInitial().resourceVersions, 7);
  assert.equal(requireInitial().aggregateVersions, 0);
  assert.equal(requireInitial().settings, counts.settings);
  assert.equal(
    requireInitial().aggregates,
    counts.aggregates,
    '聚合基线必须取启动迁移后的实库计数',
  );
  assert.ok(requireInitial().visibleAggregates <= requireInitial().aggregates);
  assert.equal(
    requireInitial().visibleAggregates,
    Number(requireInstance().query.get('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 0').n),
    'visibleAggregates 与临时库 hidden=0 计数一致',
  );
});

test('真库副本启动前已关闭资源自动同步与通知渠道', { skip }, (t) => {
  const { isolation } = requireReal();
  assert.equal(
    isolation.resources.autoUpdateEnabledAfter,
    0,
    'resources.source_auto_update 必须全部为 0',
  );
  assert.ok(isolation.resources.updated > 0, '隔离写必须实际更新资源行');
  assert.equal(isolation.notificationChannels.status, 'disabled', '通知渠道隔离写必须执行');
  assert.equal(
    isolation.notificationChannels.enabledAfter,
    0,
    'notification_channels.enabled 必须全部为 0',
  );
  assert.equal(isolation.familyServices.writes, 0, 'family_services 只记录计数，不做写入');
  assert.equal(
    dbCounts().settings,
    requireInitial().settings,
    'settings 行数保持启动迁移后基线（隔离写不得新增/修改 settings 行）',
  );
  t.diagnostic(
    `隔离写证据：resources ${isolation.resources.updated} 行 source_auto_update=0（剩余启用 ${isolation.resources.autoUpdateEnabledAfter}）；` +
      `notification_channels ${isolation.notificationChannels.updated}/${isolation.notificationChannels.total} 行 enabled=0；` +
      `family_services ${isolation.familyServices.total} 行（无写入）`,
  );
});

async function expectResourceDetail(row: QueryRow): Promise<void> {
  const detail = await requireInstance().request(`/api/resources/${row.id}`);
  expectJson(detail, 200, 'GET /api/resources/:id');
  assert.equal(detail.body.resource.id, row.id);
  expectSameRealValue(detail.body.resource.slug, row.slug, '资源详情 slug 不一致：/resource/slug');
  expectSameRealValue(detail.body.resource.kind, row.kind, '资源详情 kind 不一致：/resource/kind');
}

async function expectResourceVersionPagination(row: QueryRow): Promise<ApiItem[] | null> {
  const total = Number(
    requireInstance().query.get(
      'SELECT COUNT(*) AS n FROM resource_versions WHERE resource_id = ?',
      [row.id],
    ).n,
  );
  const pages = Math.ceil(total / 2);
  let firstPageItems: ApiItem[] | null = null;
  for (let page = 1; page <= pages; page += 1) {
    const result = await requireInstance().request(
      `/api/resources/${row.id}/versions?pageSize=2&page=${page}`,
    );
    expectJson(result, 200, 'GET /api/resources/:id/versions');
    assert.equal(result.body.page, page);
    assert.equal(result.body.pageSize, 2);
    assert.equal(result.body.total, total);
    assert.equal(result.body.items.length, Math.min(2, total - (page - 1) * 2), '版本分页条目数');
    assert.equal(result.body.hasMore, page * 2 < total);
    if (total >= 2 && page === 1) firstPageItems = result.body.items;
  }
  const beyond = await requireInstance().request(
    `/api/resources/${row.id}/versions?pageSize=2&page=${pages + 1}`,
  );
  expectJson(beyond, 200, 'GET /api/resources/:id/versions 越界页');
  assert.deepEqual(beyond.body.items, []);
  assert.equal(beyond.body.hasMore, false);
  const invalid = await requireInstance().request(`/api/resources/${row.id}/versions?pageSize=0`);
  expectStatus(invalid, 400, 'GET /api/resources/:id/versions 非法分页');
  return firstPageItems;
}

test('21 个真实资源（含归档）逐个详情一致，列表只含未归档资源', { skip }, async () => {
  const rows = requireInstance().query.all(
    'SELECT id, slug, name, kind FROM resources ORDER BY id',
  );
  assert.equal(rows.length, 21);
  const visible = requireInstance().query.all(
    'SELECT id, slug, name, kind FROM resources WHERE merged_into IS NULL ORDER BY id',
  );
  assert.equal(visible.length, 12);
  const list = await requireInstance().request('/api/resources');
  expectJson(list, 200, 'GET /api/resources');
  const listed = list.body.items.map((item) => item.id).sort((a, b) => a - b);
  assert.deepEqual(
    listed,
    visible.map((row) => row.id).sort((a, b) => a - b),
    '列表只含未归档资源',
  );

  let diffProbe = null;
  for (const row of rows) {
    await expectResourceDetail(row);
    const firstPageItems = await expectResourceVersionPagination(row);
    if (firstPageItems) diffProbe = { id: row.id, items: firstPageItems };
  }

  assert.ok(diffProbe, '至少一个真实资源必须有 >=2 个版本');
  const newer = diffProbe.items[0];
  const older = diffProbe.items[1];
  const diff = await requireInstance().request(
    `/api/resources/${diffProbe.id}/versions/diff?from=${older.id}&to=${newer.id}`,
  );
  expectJson(diff, 200, 'GET /api/resources/:id/versions/diff');
  assert.equal(diff.body.from.id, older.id);
  assert.equal(diff.body.to.id, newer.id);
});

test('复制真实资源后列表 13、版本 +1，删除后 12/7 且真实行不变', { skip }, async () => {
  const row = requireInstance().query.get(
    "SELECT id, kind FROM resources WHERE kind = 'rules' ORDER BY id LIMIT 1",
  );
  assert.ok(row, '真库需至少一个 rules 资源用于复制');
  const fingerprint = rowFingerprint(row.id);
  const versionsBefore = dbCounts().resourceVersions;

  const duplicated = await requireInstance().request(`/api/resources/${row.id}/duplicate`, {
    method: 'POST',
  });
  expectJson(duplicated, 201, 'POST /api/resources/:id/duplicate');
  const copyId = duplicated.body.resource.id;
  createdResources.add(copyId);
  assert.notEqual(copyId, row.id);
  expectSameRealValue(
    duplicated.body.resource.kind,
    row.kind,
    '复制体 kind 不一致：/resource/kind',
  );

  const listAfter = await requireInstance().request('/api/resources');
  expectJson(listAfter, 200, 'GET /api/resources 复制后');
  assert.equal(listAfter.body.items.length, 13);
  assert.equal(dbCounts().resourceVersions, versionsBefore + 1);

  const readCopy = await requireInstance().request(`/api/resources/${copyId}`);
  expectJson(readCopy, 200, 'GET /api/resources/:id 复制体');

  const deleted = await requireInstance().request(`/api/resources/${copyId}`, { method: 'DELETE' });
  expectJson(deleted, 200, 'DELETE /api/resources/:id 复制体');
  createdResources.delete(copyId);

  const listRestored = await requireInstance().request('/api/resources');
  expectJson(listRestored, 200, 'GET /api/resources 删除复制体后');
  assert.equal(listRestored.body.items.length, 12);
  assert.equal(dbCounts().resourceVersions, versionsBefore);
  assert.equal(rowFingerprint(row.id), fingerprint, '真实资源行哈希必须不变');
});

test('聚合列表排除 hidden、详情按 ID 可读；无 profile 时记录限制', { skip }, async (t) => {
  const rows = requireInstance().query.all(
    'SELECT id, name, hidden, kind, config FROM aggregates ORDER BY id',
  );
  // 2.6.0 启动迁移：8 个旧聚合 + 9 个自动单资源聚合（见「真库基线分布」），不得丢失旧聚合。
  const autoSingle = rows.filter((row) => String(row.name).endsWith(' · 单资源')).length;
  assert.equal(autoSingle, 9, '自动单资源聚合数');
  assert.equal(rows.length, requireReal().initialCounts.aggregates + autoSingle);
  const visibleIds = rows.filter((row) => Number(row.hidden) === 0).map((row) => row.id);

  const list = await requireInstance().request('/api/aggregates');
  expectJson(list, 200, 'GET /api/aggregates');
  assert.equal(list.body.items.length, requireInitial().visibleAggregates);
  assert.deepEqual(
    list.body.items.map((item) => item.id).sort((a, b) => a - b),
    visibleIds.sort((a, b) => a - b),
  );

  for (const row of rows) {
    const detail = await requireInstance().request(`/api/aggregates/${row.id}`);
    expectJson(detail, 200, 'GET /api/aggregates/:id');
    assert.equal(detail.body.aggregate.id, row.id);
  }

  const profiles = rows.filter((row) => row.kind === 'profile');
  if (!profiles.length) {
    t.diagnostic('master 无 profile 聚合：只读预览限制记录，预览/下载由临时合成 profile 覆盖');
    return;
  }
  const profile = profiles[0];
  let config;
  try {
    config = JSON.parse(profile.config || '{}');
  } catch {
    config = {};
  }
  if (Array.isArray(config.subscriptions) && config.subscriptions.length) {
    t.diagnostic('master profile 含真实订阅源：跳过预览抓取，避免访问外部地址');
    return;
  }
  const preview = await requireInstance().request(`/api/aggregates/${profile.id}/profile/preview`);
  expectJson(preview, 200, 'GET /api/aggregates/:id/profile/preview');
  assert.equal(preview.body.tokensMasked, true);
  const versions = await requireInstance().request(
    `/api/aggregates/${profile.id}/profile/versions`,
  );
  expectJson(versions, 200, 'GET /api/aggregates/:id/profile/versions');
  assert.equal(versions.body.total, 0);
});

async function createSyntheticResource(baseline: Counts): Promise<number> {
  const resourceCreate = await requireInstance().request('/api/resources', {
    method: 'POST',
    body: {
      name: '合成规则资源',
      slug: `${prefix}rules`,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,p2cd.example,REJECT\n',
    },
  });
  expectJson(resourceCreate, 201, 'POST /api/resources 合成资源');
  const resourceId = resourceCreate.body.resource.id;
  createdResources.add(resourceId);
  assert.equal(dbCounts().resources, baseline.resources + 1);
  assert.equal(dbCounts().resourceVersions, baseline.resourceVersions + 1);
  return resourceId;
}

async function createSyntheticRulesAggregate(
  resourceId: number,
  baseline: Counts,
): Promise<{ id: number; revision: number }> {
  const aggregateCreate = await requireInstance().request('/api/aggregates', {
    method: 'POST',
    body: {
      name: '合成规则聚合',
      slug: `${prefix}agg-rules`,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
    },
  });
  expectJson(aggregateCreate, 201, 'POST /api/aggregates 合成规则聚合');
  const aggregateId = aggregateCreate.body.aggregate.id;
  createdAggregates.add(aggregateId);
  assert.equal(dbCounts().aggregates, baseline.aggregates + 1);
  const listAfterCreate = await requireInstance().request('/api/aggregates');
  expectJson(listAfterCreate, 200, 'GET /api/aggregates 创建后');
  assert.equal(listAfterCreate.body.items.length, requireInitial().visibleAggregates + 1);
  return { id: aggregateId, revision: aggregateCreate.body.aggregate.revision };
}

async function updateTogglePreviewDeleteAggregate(
  resourceId: number,
  aggregate: { id: number; revision: number },
  baseline: Counts,
): Promise<void> {
  const aggregateId = aggregate.id;
  const aggregateUpdate = await requireInstance().request(`/api/aggregates/${aggregateId}`, {
    method: 'PUT',
    body: { name: '合成规则聚合改', revision: aggregate.revision },
  });
  expectJson(aggregateUpdate, 200, 'PUT /api/aggregates/:id 合成规则聚合');

  const aggregateToggle = await requireInstance().request(
    `/api/aggregates/${aggregateId}/enabled`,
    {
      method: 'PATCH',
      body: { enabled: false, revision: aggregateUpdate.body.aggregate.revision },
    },
  );
  expectJson(aggregateToggle, 200, 'PATCH /api/aggregates/:id/enabled 合成规则聚合');
  assert.equal(aggregateToggle.body.aggregate.enabled, false);

  const aggregatePreview = await requireInstance().request('/api/aggregates/preview', {
    method: 'POST',
    body: {
      name: '合成预览聚合',
      slug: `${prefix}agg-preview`,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
    },
  });
  expectJson(aggregatePreview, 200, 'POST /api/aggregates/preview 合成规则聚合');

  const aggregateDelete = await requireInstance().request(`/api/aggregates/${aggregateId}`, {
    method: 'DELETE',
  });
  expectJson(aggregateDelete, 200, 'DELETE /api/aggregates/:id 合成规则聚合');
  createdAggregates.delete(aggregateId);
  assert.equal(dbCounts().aggregates, baseline.aggregates);
  assert.equal(
    (await requireInstance().request('/api/aggregates')).body.items.length,
    requireInitial().visibleAggregates,
  );
}

async function createSyntheticProfile(
  resourceId: number,
): Promise<{ id: number; revision: number }> {
  const profileCreate = await requireInstance().request('/api/aggregates', {
    method: 'POST',
    body: {
      name: '合成整包配置',
      slug: `${prefix}profile`,
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: resourceId, interval: 86400 }],
        groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        final: 'PROXY',
      },
    },
  });
  expectJson(profileCreate, 201, 'POST /api/aggregates 合成 profile');
  const profileId = profileCreate.body.aggregate.id;
  createdAggregates.add(profileId);
  assert.equal(dbCounts().aggregateVersions, 1);
  return { id: profileId, revision: profileCreate.body.aggregate.revision };
}

async function readAndUpdateProfile(
  resourceId: number,
  profileId: number,
  revision: number,
): Promise<number> {
  const preview = await requireInstance().request(`/api/aggregates/${profileId}/profile/preview`);
  expectJson(preview, 200, 'GET profile/preview');
  assert.equal(preview.body.tokensMasked, true);

  const download = await requireInstance().request(`/api/aggregates/${profileId}/profile/download`);
  expectStatus(download, 200, 'GET profile/download');
  assert.match(download.headers['content-type'], /^text\/yaml; charset=utf-8$/);
  assert.match(
    download.headers['content-disposition'],
    new RegExp(`attachment; filename="${prefix}profile\\.yaml"`),
  );
  assert.equal(Number(download.headers['content-length']), download.buffer.length);
  // 2.6.0 profile rule-provider 使用 profile 自有路径/token，不再拼接资源直链。
  assert.ok(
    download.text.includes(`/profile/${prefix}profile/rule/`),
    '合成下载内容必须引用 profile 自有 provider 路径',
  );
  assert.equal(download.text.includes(`${prefix}rules`), false, '下载内容不得出现资源直链/slug');

  const versions1 = await requireInstance().request(
    `/api/aggregates/${profileId}/profile/versions`,
  );
  expectJson(versions1, 200, 'GET profile/versions 初版');
  assert.equal(versions1.body.total, 1);

  const profileUpdate = await requireInstance().request(`/api/aggregates/${profileId}`, {
    method: 'PUT',
    body: {
      revision,
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: resourceId, interval: 86400 }],
        groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        final: 'DIRECT',
      },
    },
  });
  expectJson(profileUpdate, 200, 'PUT /api/aggregates/:id 合成 profile');
  assert.equal(dbCounts().aggregateVersions, 2);
  return profileUpdate.body.aggregate.revision;
}

async function restoreAndDeleteProfile(
  profileId: number,
  revision: number,
  baseline: Counts,
): Promise<void> {
  const versions2 = await requireInstance().request(
    `/api/aggregates/${profileId}/profile/versions`,
  );
  expectJson(versions2, 200, 'GET profile/versions 二版');
  assert.equal(versions2.body.total, 2);
  const newest = versions2.body.items[0];
  const oldest = versions2.body.items[1];

  const diff = await requireInstance().request(
    `/api/aggregates/${profileId}/profile/versions/diff?from=${oldest.id}&to=${newest.id}`,
  );
  expectJson(diff, 200, 'GET profile/versions/diff');

  const restore = await requireInstance().request(
    `/api/aggregates/${profileId}/profile/versions/${oldest.id}/restore`,
    { method: 'POST', body: { revision } },
  );
  expectJson(restore, 200, 'POST profile/versions/:version/restore');
  assert.equal(restore.body.aggregate.config.final, 'PROXY');

  const profileDelete = await requireInstance().request(`/api/aggregates/${profileId}`, {
    method: 'DELETE',
  });
  expectJson(profileDelete, 200, 'DELETE /api/aggregates/:id 合成 profile');
  createdAggregates.delete(profileId);
  assert.equal(dbCounts().aggregateVersions, 0);
  assert.equal(dbCounts().aggregates, baseline.aggregates);
}

async function deleteSyntheticResourceAndVerify(
  resourceId: number,
  baseline: Counts,
): Promise<void> {
  const resourceDelete = await requireInstance().request(`/api/resources/${resourceId}`, {
    method: 'DELETE',
  });
  expectJson(resourceDelete, 200, 'DELETE /api/resources/:id 合成资源');
  createdResources.delete(resourceId);

  expectBaseline(dbCounts(), '恢复后');
  assert.equal(
    (await requireInstance().request('/api/resources')).body.items.length,
    baseline.visibleResources,
  );
  const leftovers = prefixLeftovers();
  assert.equal(leftovers.resources, 0);
  assert.equal(leftovers.aggregates, 0);
}

test('临时前缀对象全链路 CRUD 后基线恢复、零残留', { skip }, async () => {
  const baseline = dbCounts();
  expectBaseline(baseline);

  const resourceId = await createSyntheticResource(baseline);
  const aggregate = await createSyntheticRulesAggregate(resourceId, baseline);
  await updateTogglePreviewDeleteAggregate(resourceId, aggregate, baseline);
  const profile = await createSyntheticProfile(resourceId);
  const profileRevision = await readAndUpdateProfile(resourceId, profile.id, profile.revision);
  await restoreAndDeleteProfile(profile.id, profileRevision, baseline);
  await deleteSyntheticResourceAndVerify(resourceId, baseline);
});

test('真实值比较失败消息只包含字段路径（哨兵）', () => {
  const sentinel = 'p2cd-sentinel-do-not-print';
  assert.throws(
    () =>
      expectSameRealValue(
        `${sentinel}-actual`,
        `${sentinel}-expected`,
        '资源详情 slug 不一致：/resource/slug',
      ),
    (err: Error) => {
      assert.equal(String(err.message).includes(sentinel), false, '失败消息不得包含真实值');
      return true;
    },
  );
});
