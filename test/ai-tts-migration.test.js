import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tts-migration-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource, migrateTtsResources, findResourceById } = await import('../src/db.js');
const { encryptSecret } = await import('../src/crypto.js');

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

test('迁移：不可迁移资源保留原值并暴露固定 ttsResave 原因', () => {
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
});
