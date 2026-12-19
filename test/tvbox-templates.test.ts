import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tvbox-templates-test-'));
process.env.DATA_DIR = dataDir;

const {
  TVBOX_TEMPLATE_MAX_LENGTH,
  applyTvboxTemplates,
  maskTemplateUrl,
  normalizeTvboxTemplates,
  previewTvboxChannelRows,
  renderTvboxTemplate,
  validateTvboxTemplate,
} = await import('../src/modules/tvbox/service.js');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('模板校验：http/https、占位符与长度', () => {
  assert.equal(validateTvboxTemplate('', { field: 'epgTemplate' }).ok, true);
  assert.equal(
    validateTvboxTemplate('https://epg.example/{name}.xml', { field: 'epgTemplate' }).ok,
    true,
  );
  assert.equal(
    validateTvboxTemplate('http://logo.example/{id}.png', { field: 'logoTemplate' }).ok,
    true,
  );

  const noPlaceholder = validateTvboxTemplate('https://epg.example/fixed.xml');
  assert.equal(noPlaceholder.ok, false);
  assert.match(noPlaceholder.error, /{name}|{id}/);

  const ftp = validateTvboxTemplate('ftp://epg.example/{name}.xml');
  assert.equal(ftp.ok, false);

  const js = validateTvboxTemplate('javascript:alert("x")');
  assert.equal(js.ok, false);

  const data = validateTvboxTemplate('data:text/html,{name}');
  assert.equal(data.ok, false);

  const tooLong = validateTvboxTemplate(
    `https://epg.example/{name}/${'a'.repeat(TVBOX_TEMPLATE_MAX_LENGTH)}`,
  );
  assert.equal(tooLong.ok, false);

  const privateHost = validateTvboxTemplate('http://127.0.0.1/{name}.xml');
  assert.equal(privateHost.ok, false);
  assert.match(privateHost.error, /内网|本地/);

  const localhost = validateTvboxTemplate('http://localhost/{name}.xml');
  assert.equal(localhost.ok, false);

  for (const host of ['localhost.', 'LOCALHOST.', 'x.local.', 'x.internal.', '127.0.0.1..']) {
    const dotted = validateTvboxTemplate(`http://${host}/{name}.xml`);
    assert.equal(dotted.ok, false, host);
  }

  const unknown = validateTvboxTemplate('https://epg.example/{channel}.xml');
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /\{channel\}/);
});

test('模板渲染：值 URL 编码，{date} 固定 Asia/Shanghai', () => {
  const rendered = renderTvboxTemplate(
    'https://epg.example/{group}/{name}.xml?id={id}&d={date}',
    { name: 'CCTV 1', group: '央视/高清', tvgId: 'cctv1' },
    { date: new Date('2026-11-07T16:30:00Z') },
  );
  assert.equal(
    rendered,
    'https://epg.example/%E5%A4%AE%E8%A7%86%2F%E9%AB%98%E6%B8%85/CCTV%201.xml?id=cctv1&d=20261108',
  );
  const logo = renderTvboxTemplate('https://logo.example/{name}.png', { name: 'A&B' });
  assert.equal(logo, 'https://logo.example/A%26B.png');
});

test('模板只补全空值，不覆盖已有 epg/logo', () => {
  const config = {
    lives: [
      { name: 'CCTV1', epg: '', logo: 'https://old.example/logo.png' },
      { name: 'CCTV2', epg: 'https://old.example/epg.xml' },
      { name: 'CCTV3' },
      { name: 'CCTV4', epg: null, logo: '' },
    ],
  };
  const result = applyTvboxTemplates(config, {
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: 'https://logo.example/{name}.png',
  });
  assert.equal(result.updated, 6);
  assert.equal(result.changed, true);
  assert.equal(config.lives[0].epg, 'https://epg.example/CCTV1.xml');
  assert.equal(config.lives[0].logo, 'https://old.example/logo.png');
  assert.equal(config.lives[1].epg, 'https://old.example/epg.xml');
  assert.equal(config.lives[1].logo, 'https://logo.example/CCTV2.png');
  assert.equal(config.lives[2].epg, 'https://epg.example/CCTV3.xml');
  assert.equal(config.lives[3].logo, 'https://logo.example/CCTV4.png');
});

test('模板不修改多仓或没有 lives 的配置', () => {
  const multi = { urls: [{ name: 'a', url: 'https://a.example/tvbox.json' }] };
  const multiResult = applyTvboxTemplates(multi, {
    epgTemplate: 'https://epg.example/{name}.xml',
  });
  assert.equal(multiResult.updated, 0);
  assert.deepEqual(multi, { urls: [{ name: 'a', url: 'https://a.example/tvbox.json' }] });

  const empty = applyTvboxTemplates(
    { sites: [] },
    {
      logoTemplate: 'https://logo.example/{name}.png',
    },
  );
  assert.equal(empty.updated, 0);
  assert.equal(empty.changed, false);
});

test('模板预览最多 20 条并掩码 query', () => {
  const channels = Array.from({ length: 25 }, (_, index) => ({
    name: `频道${index + 1}`,
    group: '测试',
    tvgId: `c${index + 1}`,
    epg: index === 0 ? 'https://old.example/epg.xml?token=secret' : '',
  }));
  const rows = previewTvboxChannelRows(
    channels,
    {
      epgTemplate: 'https://epg.example/{name}.xml?key={id}',
      logoTemplate: 'https://logo.example/{name}.png?sign=abc',
    },
    { limit: 20, date: new Date('2026-11-07T00:00:00Z') },
  );
  assert.equal(rows.length, 20);
  assert.equal(rows[0].epg, 'https://old.example/epg.xml?****');
  assert.equal(rows[1].epg, 'https://epg.example/%E9%A2%91%E9%81%932.xml?****');
  assert.equal(rows[0].logo, 'https://logo.example/%E9%A2%91%E9%81%931.png?****');
});

test('同时校验两个模板并阻止内网地址', () => {
  const ok = normalizeTvboxTemplates({
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: 'https://logo.example/{id}.png',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.epgTemplate, 'https://epg.example/{name}.xml');

  const bad = normalizeTvboxTemplates({
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: 'http://203.0.113.2/{name}.png',
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.field, 'logoTemplate');
});

test('maskTemplateUrl 对无 query 的地址保持 host + path', () => {
  assert.equal(
    maskTemplateUrl('https://epg.example/a.xml?token=secret'),
    'https://epg.example/a.xml?****',
  );
  assert.equal(maskTemplateUrl('https://epg.example/a.xml'), 'https://epg.example/a.xml');
  assert.equal(maskTemplateUrl('not a url?token=x'), 'not a url');
});
