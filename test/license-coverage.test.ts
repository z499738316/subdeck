import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { webClosure } from '../scripts/check-licenses.mjs';

/*
 * B8-AC-01/07：许可证/第三方通知覆盖与依赖白名单。
 * 只读静态断言 + 运行 licenses:check；不联网、不改仓库。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const notices = read('THIRD_PARTY_NOTICES.md');

function makeLicenseRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-license-test-'));
  for (const file of ['package.json', 'package-lock.json', 'THIRD_PARTY_NOTICES.md'])
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  fs.cpSync(path.join(root, 'licenses'), path.join(dir, 'licenses'), { recursive: true });
  fs.symlinkSync(path.join(root, 'web'), path.join(dir, 'web'), 'dir');
  return dir;
}

function runLicenseCheck(licenseRoot: string) {
  return spawnSync(process.execPath, ['--no-warnings', 'scripts/check-licenses.mjs'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, SUB_DECK_LICENSE_ROOT: licenseRoot },
  });
}

test('运行时依赖符合白名单', () => {
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/csrf-protection',
    '@fastify/env',
    '@fastify/error',
    '@fastify/etag',
    '@fastify/helmet',
    '@fastify/multipart',
    '@fastify/rate-limit',
    '@fastify/request-context',
    '@fastify/static',
    'fastify',
    'nodemailer',
    'pino',
    'undici',
  ]);
  assert.equal(pkg.license, 'AGPL-3.0-only');
  assert.equal(pkg.private, true);
});

test('LICENSE 保留 AGPL-3.0 原文并带项目版权行；镜像许可证目录齐全', () => {
  const license = read('LICENSE');
  assert.match(license, /Copyright \(C\) 2026 Subdeck Contributors/);
  assert.match(license, /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.equal(license, read('licenses/Sub-Deck-AGPL-3.0.txt'));
  for (const file of [
    'MIT.txt',
    'MIT-0.txt',
    'ISC.txt',
    'Apache-2.0.txt',
    'BSD-2-Clause.txt',
    'BSD-3-Clause.txt',
    '0BSD.txt',
  ]) {
    const text = read(path.join('licenses', file));
    assert.ok(text.trim().length > 200, `${file} 文本过短`);
  }
});

test('THIRD_PARTY_NOTICES 覆盖生产依赖、前端闭包、Sub-Store/VM/Node', () => {
  for (const name of [
    'fastify',
    '@fastify/cookie',
    'nodemailer',
    'react',
    'react-dom',
    '@radix-ui/react-dialog',
    '@tanstack/react-query',
    '@tanstack/react-table',
    'recharts',
    '@codemirror/view',
    'lucide-react',
    'zod',
    'Sub-Store',
    'VictoriaMetrics',
    'Node.js',
    'Alpine',
  ])
    assert.ok(notices.includes(name), `通知缺少 ${name}`);
  assert.match(notices, /BEGIN LICENSE INVENTORY/);
  assert.match(notices, /END LICENSE INVENTORY/);
  assert.match(notices, /\| `fastify` \| `[^`]+` \| `MIT` \|/);
  assert.match(notices, /\| `@fastify\/cookie` \| `[^`]+` \| `MIT` \|/);
  assert.match(notices, /\| `nodemailer` \| `10\.6\.5` \| `MIT-0` \|/);
  assert.match(notices, /\| MIT-0 \| `licenses\/MIT-0\.txt` \|/);
});

test('仅构建期 MPL-2.0 依赖有单列排除理由', () => {
  assert.match(notices, /构建期依赖（不随运行 bundle 分发）/);
  for (const name of ['lightningcss', 'axe-core', '@axe-core/playwright'])
    assert.ok(notices.includes(name), `构建期依赖缺少 ${name}`);
  assert.match(notices, /不随 bundle 分发/);
});

test('licenses:check 退出 0 且清单覆盖', () => {
  const result = spawnSync(process.execPath, ['--no-warnings', 'scripts/check-licenses.mjs'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const match = result.stdout.match(/licenses:check — (\d+) components, (\d+) notices, 0 errors/);
  assert.ok(match, result.stdout);
  assert.equal(Number(match[1]), Number(match[2]), '组件数与通知行数应一致');
});

test('licenses:check 缺通知行/缺许可证文本时非 0 退出（fail-closed）', () => {
  const dir = makeLicenseRoot();
  try {
    const noticesFile = path.join(dir, 'THIRD_PARTY_NOTICES.md');
    const original = fs.readFileSync(noticesFile, 'utf8');
    fs.writeFileSync(noticesFile, original.replace(/^\| `fastify` \|.*\n/m, ''));
    const missingRow = runLicenseCheck(dir);
    assert.notEqual(missingRow.status, 0, '缺通知行必须非 0 退出');
    assert.match(missingRow.stderr, /通知缺少组件：fastify@/);

    fs.writeFileSync(noticesFile, original);
    fs.rmSync(path.join(dir, 'licenses', 'MIT.txt'));
    const missingText = runLicenseCheck(dir);
    assert.notEqual(missingText.status, 0, '缺许可证文本必须非 0 退出');
    assert.match(missingText.stderr, /缺少许可证文本：licenses\/MIT\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('web/src 未安装的裸 import 在许可证闭包中 fail-closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-license-web-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'bad.ts'),
      "import value from 'subdeck-not-installed-package';\nexport default value;\n",
    );
    assert.throws(() => webClosure(dir), /无法解析 web\/src import：subdeck-not-installed-package/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
