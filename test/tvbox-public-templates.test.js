import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tvbox-public-test-'));
process.env.DATA_DIR = dataDir;

const {
  db,
  findResourceById,
  insertResource,
  updateResource,
  updateResourceTvboxTemplates,
} = await import('../src/db.js');
const { renderPublicContent } = await import('../src/resources.js');
const { buildTvboxConfig } = await import('../src/tvbox.js');

let counter = 0;

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  db.exec('DELETE FROM resources');
});

function addTvbox(content, overrides = {}) {
  counter += 1;
  return insertResource({
    slug: `public-tvbox-${counter}`,
    name: `公开 TVBox ${counter}`,
    kind: 'tvbox_json',
    behavior: 'classical',
    format: 'json',
    interval: 86400,
    description: '',
    content,
    sourceUrl: '',
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

test('未设置模板时公开输出与原始内容逐字节一致', () => {
  const content = `{\n    "lives": [\n        {"name": "CCTV1", "url": "https://live.example/1.m3u8", "epg": ""}\n    ],\n    "sites": []\n}`;
  const created = addTvbox(content);
  const resource = findResourceById(created.id);
  assert.deepEqual(resource.tvbox, { epgTemplate: '', logoTemplate: '' });
  const output = renderPublicContent(resource);
  assert.equal(output.body, content);
  assert.equal(output.contentType, 'application/json; charset=utf-8');
});

test('设置模板后只补全空 epg/logo，已有值、路径与结构不变', () => {
  const content = JSON.stringify({
    sites: [{ key: 's', name: '站点', api: 'https://api.example/config' }],
    lives: [
      { name: 'CCTV1', url: 'https://live.example/1.m3u8', epg: '', logo: '' },
      { name: 'CCTV2', url: 'https://live.example/2.m3u8', epg: 'https://old.example/epg.xml', logo: '' },
    ],
    extra: { keep: true },
  }, null, 4);
  const created = addTvbox(content);
  updateResourceTvboxTemplates(created.id, {
    epgTemplate: 'https://epg.example/{name}.xml?token=secret',
    logoTemplate: 'https://logo.example/{group}/{name}.png',
  });
  const resource = findResourceById(created.id);
  const output = renderPublicContent(resource);
  const parsed = JSON.parse(output.body);
  assert.equal(parsed.sites[0].api, 'https://api.example/config');
  assert.equal(parsed.extra.keep, true);
  assert.equal(parsed.lives[0].epg, 'https://epg.example/CCTV1.xml?token=secret');
  assert.equal(parsed.lives[0].logo, 'https://logo.example//CCTV1.png');
  assert.equal(parsed.lives[1].epg, 'https://old.example/epg.xml');
  assert.equal(parsed.lives[1].logo, 'https://logo.example//CCTV2.png');
  assert.deepEqual(resource.tvbox, {
    epgTemplate: 'https://epg.example/{name}.xml?token=secret',
    logoTemplate: 'https://logo.example/{group}/{name}.png',
  });
});

test('清空模板后恢复原始输出', () => {
  const content = '{"lives":[{"name":"CCTV1","url":"https://live.example/1.m3u8"}]}';
  const created = addTvbox(content);
  updateResourceTvboxTemplates(created.id, {
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: '',
  });
  assert.notEqual(renderPublicContent(findResourceById(created.id)).body, content);
  updateResourceTvboxTemplates(created.id, { epgTemplate: '', logoTemplate: '' });
  assert.equal(renderPublicContent(findResourceById(created.id)).body, content);
});

test('普通保存内容不会清空已设置的模板', () => {
  const content = JSON.stringify({
    lives: [{ name: 'CCTV1', url: 'https://live.example/1.m3u8', epg: '' }],
  });
  const created = addTvbox(content);
  updateResourceTvboxTemplates(created.id, {
    epgTemplate: 'https://epg.example/{name}.xml',
  });
  const current = findResourceById(created.id);
  const nextContent = JSON.stringify({
    lives: [{ name: 'CCTV2', url: 'https://live.example/2.m3u8', epg: '' }],
  });
  updateResource(created.id, { ...current, content: nextContent });
  const saved = findResourceById(created.id);
  assert.deepEqual(saved.tvbox, {
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: '',
  });
  const parsed = JSON.parse(renderPublicContent(saved).body);
  assert.equal(parsed.lives[0].epg, 'https://epg.example/CCTV2.xml');
});

test('多仓索引不修改子内容', () => {
  const content = JSON.stringify({
    urls: [
      { name: '子源 A', url: 'https://a.example/tvbox.json' },
      { name: '子源 B', url: 'https://b.example/tvbox.json' },
    ],
  }, null, 2);
  const created = addTvbox(content);
  updateResourceTvboxTemplates(created.id, {
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: 'https://logo.example/{name}.png',
  });
  assert.equal(renderPublicContent(findResourceById(created.id)).body, content);
});

test('单配置 TVBox 聚合应用资源模板', async () => {
  const content = JSON.stringify({
    lives: [
      { name: 'CCTV1', url: 'https://live.example/1.m3u8', epg: '' },
      { name: 'CCTV2', url: 'https://live.example/2.m3u8', epg: 'https://old.example/e.xml' },
    ],
  });
  const created = addTvbox(content, { name: '聚合模板资源' });
  updateResourceTvboxTemplates(created.id, {
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: 'https://logo.example/{name}.png',
  });
  const result = await buildTvboxConfig(
    { customResourceIds: [created.id] },
    { resolveResource: findResourceById }
  );
  assert.equal(result.config.lives[0].epg, 'https://epg.example/CCTV1.xml');
  assert.equal(result.config.lives[0].logo, 'https://logo.example/CCTV1.png');
  assert.equal(result.config.lives[1].epg, 'https://old.example/e.xml');
  assert.equal(result.config.lives[1].logo, 'https://logo.example/CCTV2.png');
});
