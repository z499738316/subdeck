import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tts-migration-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource, migrateTtsResources, findResourceById } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let counter = 0;
function insertTts({
  typeConfig = {},
  endpoints = [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
  baseUrl = 'https://api.example.com',
  auth = 'bearer',
  key = 'k',
  modelType = 'tts',
  slugPrefix = 'mig-tts',
} = {}) {
  counter += 1;
  const created = insertResource({
    slug: `${slugPrefix}-${counter}`,
    name: `迁移 ${counter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: key ? encryptSecret(key) : '',
    ai: {
      protocol: 'openai',
      modelType,
      endpoints,
      baseUrl,
      model: 'seed-tts-2.0',
      auth,
      allowPrivate: false,
      capabilities: ['text'],
      typeConfig,
      limits: {},
    },
  });
  return created.id;
}

function rawTypeConfig(id) {
  return db.prepare('SELECT ai_type_config FROM resources WHERE id = ?').get(id).ai_type_config;
}

function backupFiles() {
  return fs
    .readdirSync(dataDir)
    .filter(
      (name) =>
        name.startsWith('subdeck.db.bak-tts-') && !name.endsWith('.secret.key')
    );
}

test('迁移：无 provider 回填 openai、voices[0] → defaultVoice、删除旧字段且幂等', () => {
  const id = insertTts({
    typeConfig: {
      voices: [' serena ', 'dylan'],
      formats: ['mp3', 'wav'],
      sampleRates: [16000, 24000],
      strictVoices: true,
    },
  });

  const first = migrateTtsResources();
  assert.equal(first.total, 1);
  assert.equal(first.migrated, 1);
  assert.equal(first.failed, 0);
  assert.deepEqual(JSON.parse(rawTypeConfig(id)), {
    defaultVoice: 'serena',
    provider: 'openai',
  });

  const copies = backupFiles();
  assert.ok(copies.length >= 1, '迁移前必须备份 subdeck.db');
  const backup = path.join(dataDir, copies.sort().at(-1));
  assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
  assert.ok(fs.existsSync(`${backup}.secret.key`), '迁移必须同时备份 secret.key');

  const second = migrateTtsResources();
  assert.equal(second.migrated, 0);
  assert.equal(second.skipped, 1, '第二次迁移必须跳过已迁移资源');
  assert.equal(backupFiles().length, copies.length, '幂等迁移不得重复备份');
  assert.deepEqual(JSON.parse(rawTypeConfig(id)), {
    defaultVoice: 'serena',
    provider: 'openai',
  });
});

test('迁移：保留已有 provider，只清理旧字段；非 TTS 资源完全不动', () => {
  const ttsId = insertTts({
    typeConfig: {
      provider: 'azure',
      defaultVoice: 'alloy',
      voices: ['ignored'],
      strictVoices: false,
    },
    baseUrl: 'https://my-resource.openai.azure.com',
  });
  const asrId = insertTts({
    modelType: 'asr',
    slugPrefix: 'mig-asr',
    endpoints: [{ type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' }],
    typeConfig: { voices: ['keep-me'], strictVoices: true },
  });
  const embeddingId = insertTts({
    modelType: 'embedding',
    slugPrefix: 'mig-embed',
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
    typeConfig: { dimensions: 1024, voices: ['not-tts'] },
  });

  const counts = migrateTtsResources();
  assert.equal(counts.migrated, 1);
  assert.deepEqual(JSON.parse(rawTypeConfig(ttsId)), {
    provider: 'azure',
    defaultVoice: 'alloy',
  });
  assert.deepEqual(JSON.parse(rawTypeConfig(asrId)), {
    voices: ['keep-me'],
    strictVoices: true,
  });
  assert.deepEqual(JSON.parse(rawTypeConfig(embeddingId)), {
    dimensions: 1024,
    voices: ['not-tts'],
  });
});

function setupUnmigratableResources() {
  const invalidJson = insertTts({
    typeConfig: { voices: ['x'] },
    slugPrefix: 'mig-bad-json',
  });
  db.prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?').run('{not json', invalidJson);

  const noProviderKey = insertTts({
    typeConfig: {},
    auth: 'auto',
    key: '',
    slugPrefix: 'mig-no-key',
  });
  const noBase = insertTts({
    typeConfig: {},
    baseUrl: '',
    slugPrefix: 'mig-no-base',
  });
  const unknownProvider = insertTts({
    typeConfig: { provider: 'unknown-vendor' },
    slugPrefix: 'mig-unknown',
  });
  const legacyEndpoint = insertTts({
    typeConfig: { resourceId: 'seed-tts-2.0' },
    endpoints: [{ type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' }],
    slugPrefix: 'mig-volc',
  });
  const speaker = insertTts({
    typeConfig: { speaker: 'zh_male_custom_bigtts' },
    slugPrefix: 'mig-speaker',
  });

  return { invalidJson, noProviderKey, noBase, unknownProvider, legacyEndpoint, speaker };
}

function assertUnmigratableResources(ids) {
  const { invalidJson, noProviderKey, noBase, unknownProvider, legacyEndpoint, speaker } = ids;
  const counts = migrateTtsResources();
  assert.equal(counts.failed, 6);
  assert.equal(counts.migrated, 0);
  for (const id of [noProviderKey, noBase, legacyEndpoint, speaker]) {
    assert.ok(!rawTypeConfig(id).includes('provider'), '失败资源不得被写入 provider');
  }
  assert.equal(rawTypeConfig(invalidJson), '{not json');
  assert.match(
    rawTypeConfig(unknownProvider),
    /unknown-vendor/,
    '失败资源必须保留原值，不能清空'
  );

  const expectedReasons = {
    [noProviderKey]: 'missing_key',
    [noBase]: 'missing_base_url',
    [unknownProvider]: 'invalid_provider',
    [legacyEndpoint]: 'legacy_single_provider',
    [speaker]: 'legacy_single_provider',
  };
  for (const [id, reason] of Object.entries(expectedReasons)) {
    const resource = findResourceById(Number(id));
    assert.equal(resource.ai.ttsResave.needed, true, `${id} 应标记需重存`);
    assert.ok(
      resource.ai.ttsResave.reasons.includes(reason),
      `${id} 缺少原因 ${reason}：${resource.ai.ttsResave.reasons.join(',')}`
    );
  }
  const broken = findResourceById(invalidJson);
  assert.equal(broken.ai.ttsResave.needed, true);
  assert.ok(broken.ai.ttsResave.reasons.includes('missing_provider'));
}

test('迁移：不可迁移资源保留原值并暴露固定 ttsResave 原因', () => {
  assertUnmigratableResources(setupUnmigratableResources());
});

test('迁移：非字符串 provider 保留原值，标记 invalid_provider 而不是回填 openai', () => {
  const id = insertTts({
    typeConfig: { provider: 123, defaultVoice: 'serena' },
    slugPrefix: 'mig-numeric-provider',
  });

  const counts = migrateTtsResources();
  assert.equal(counts.migrated, 0, '非字符串 provider 不得被静默迁移');
  assert.deepEqual(JSON.parse(rawTypeConfig(id)), {
    provider: 123,
    defaultVoice: 'serena',
  });
  const info = findResourceById(id).ai.ttsResave;
  assert.equal(info.needed, true);
  assert.ok(info.reasons.includes('invalid_provider'), info.reasons.join(','));
  assert.ok(!info.reasons.includes('missing_provider'), info.reasons.join(','));
});

test('迁移：SELECT 与 UPDATE 之间被并发修改时 CAS 跳过，不覆盖用户写入', () => {
  const id = insertTts({
    typeConfig: { provider: 'openai', voices: ['serena'] },
    slugPrefix: 'mig-race',
  });
  const userConfig = JSON.stringify({ provider: 'azure', defaultVoice: 'alloy' });
  const originalPrepare = db.prepare.bind(db);
  let injected = false;
  db.prepare = (sql) => {
    const stmt = originalPrepare(sql);
    if (
      !injected &&
      String(sql).includes(
        'UPDATE resources SET ai_type_config = ? WHERE id = ? AND ai_type_config IS ?'
      )
    ) {
      injected = true;
      // 模拟另一个连接在 SELECT 之后、迁移 UPDATE 之前保存了用户修改。
      originalPrepare('UPDATE resources SET ai_type_config = ? WHERE id = ?').run(
        userConfig,
        id
      );
    }
    return stmt;
  };
  let counts;
  try {
    counts = migrateTtsResources();
  } finally {
    db.prepare = originalPrepare;
  }
  assert.equal(injected, true, '测试应触发并发写入注入');
  assert.equal(rawTypeConfig(id), userConfig, '并发写入不得被迁移覆盖');
  assert.equal(counts.migrated, 0);
  assert.equal(findResourceById(id).ai.ttsResave.needed, false);
});

test('迁移：备份失败时零写入并标记 aborted', () => {
  const id = insertTts({
    typeConfig: { provider: 'openai', voices: ['serena'] },
    slugPrefix: 'mig-backup-fail',
  });
  const before = rawTypeConfig(id);
  const backupsBefore = backupFiles().length;
  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    if (String(sql).includes('VACUUM INTO')) throw new Error('模拟备份失败');
    return originalPrepare(sql);
  };
  let counts;
  try {
    counts = migrateTtsResources();
  } finally {
    db.prepare = originalPrepare;
  }
  assert.equal(counts.aborted, true);
  assert.equal(counts.migrated, 0);
  assert.equal(rawTypeConfig(id), before, '备份失败不得写入任何数据');
  assert.equal(backupFiles().length, backupsBefore, '备份失败不得留下半成品备份');
});

test('S3-6b 迁移日志走注入 logger：备份失败 error 级、module=db、错误信息去 URL；跳过路径 warn 级', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const id = insertTts({
    typeConfig: { provider: 'openai', voices: ['serena'] },
    slugPrefix: 'mig-s36b-log',
  });
  const before = rawTypeConfig(id);
  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    if (String(sql).includes('VACUUM INTO')) {
      throw new Error('备份失败 https://evil.s36b.example/p/s36b-path-tok?token=s36b-query-tok');
    }
    return originalPrepare(sql);
  };
  let counts;
  try {
    counts = migrateTtsResources({ logger });
  } finally {
    db.prepare = originalPrepare;
  }
  assert.equal(counts.aborted, true);
  assert.equal(rawTypeConfig(id), before);
  const failed = lines.map((line) => JSON.parse(line)).find((record) => record.level === 'error');
  assert.equal(failed.module, 'db');
  assert.equal(failed.message, 'TTS 迁移前备份失败，已中止迁移（未写入任何数据）');
  assert.deepEqual(Object.keys(failed.context), ['error']);
  assert.match(failed.context.error, /\[url\]/);

  lines.length = 0;
  db.prepare = (sql) => {
    if (String(sql).includes("ai_model_type = 'tts'")) throw new Error('库忙 https://evil.s36b.example/p/s36b-path-tok');
    return originalPrepare(sql);
  };
  try {
    assert.deepEqual(migrateTtsResources({ logger }), { total: 0, migrated: 0, skipped: 0, failed: 0 });
  } finally {
    db.prepare = originalPrepare;
  }
  const [skipped] = lines.map((line) => JSON.parse(line));
  assert.equal(skipped.level, 'warn');
  assert.equal(skipped.module, 'db');
  assert.equal(skipped.message, 'TTS 资源迁移跳过');
  const text = lines.join('\n');
  assert.ok(!text.includes('s36b-path-tok') && !text.includes('s36b-query-tok'));
});
