/*
 * AC-09 / M22：采集器多根资产按完整版本根一致选择。
 *
 * 直接驱动 createAgentAssets（临时目录）：每版本按 roots 顺序选首个四件公开文件
 * 齐全的根作为唯一根；高优先部分根整版本跳过；公开下载与自动升级同根；
 * 缺 .sig/清单不借用低根；旧版 4 件可公开但不可升级；符号链接/穿越/白名单
 * 校验保持；facts 缓存随选根切换重算；不泄漏绝对路径。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createAgentAssets } from '../src/modules/b4/agent/assets.js';
import { makeTempDir } from './helpers/b4-app.ts';

const VERSION = '9.8.7';
const OLD_VERSION = '9.8.6';
const FILES = ['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64'] as const;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const CONTENT_TYPES: Record<string, string> = {
  'install.sh': 'text/x-shellscript',
  SHA256SUMS: 'text/plain',
  'linux-amd64': 'application/octet-stream',
  'linux-arm64': 'application/octet-stream',
};

type FilesMap = Record<string, string | Buffer>;
type Assets = ReturnType<typeof createAgentAssets>;
type CompleteAssets = {
  install: string;
  manifest: string;
  amd: Buffer;
  arm: Buffer;
  sigAmd: string;
  sigArm: string;
};

function makeRoot(t: TestContext, prefix = 'subdeck-b4-roots-'): string {
  const root = makeTempDir(prefix);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function sha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sigFor(data: Buffer): string {
  return crypto.createHash('sha512').update(data).digest().subarray(0, 64).toString('base64');
}

function writeVersion(root: string, version: string, files: FilesMap): string {
  const dir = path.join(root, version);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

function completeFiles(
  tag: string,
  withSignature: boolean,
): { files: FilesMap; expected: CompleteAssets } {
  const install = `#!/bin/sh\necho ${tag}\n`;
  const amd = Buffer.from(`amd64-${tag}`);
  const arm = Buffer.from(`arm64-${tag}`);
  const sigAmd = sigFor(amd);
  const sigArm = sigFor(arm);
  const manifest = [
    `${sha256(install)}  install.sh`,
    `${sha256(amd)}  linux-amd64`,
    `${sha256(arm)}  linux-arm64`,
  ].join('\n');
  const files: FilesMap = {
    'install.sh': install,
    SHA256SUMS: `${manifest}\n`,
    'linux-amd64': amd,
    'linux-arm64': arm,
  };
  if (withSignature) {
    files['linux-amd64.sig'] = sigAmd;
    files['linux-arm64.sig'] = sigArm;
  }
  return { files, expected: { install, manifest: `${manifest}\n`, amd, arm, sigAmd, sigArm } };
}

function seedComplete(root: string, version: string, tag: string, withSignature = true) {
  const fixture = completeFiles(tag, withSignature);
  writeVersion(root, version, fixture.files);
  return fixture.expected;
}

function expectedBuffer(expected: CompleteAssets, file: string): Buffer {
  if (file === 'install.sh') return Buffer.from(expected.install);
  if (file === 'SHA256SUMS') return Buffer.from(expected.manifest);
  return file === 'linux-amd64' ? expected.amd : expected.arm;
}

function resolvedPath(assets: Assets, version: string, file: string): string {
  const resolved = assets.resolvePath(version, file);
  assert.ok(resolved, `缺少解析结果：${file}`);
  return resolved;
}

function readResolved(assets: Assets, version: string, file: string): Buffer {
  return fs.readFileSync(resolvedPath(assets, version, file));
}

function isInside(root: string, filePath: string): boolean {
  const rootReal = fs.realpathSync(root);
  const real = fs.realpathSync(filePath);
  return real === rootReal || real.startsWith(`${rootReal}${path.sep}`);
}

test('高优先根仅部分文件：整版本跳过，公开与升级均来自低优先完整根', (t) => {
  const high = makeRoot(t);
  const low = makeRoot(t);
  writeVersion(high, VERSION, {
    'install.sh': '#!/bin/sh\necho HIGH-PARTIAL\n',
    'linux-amd64': Buffer.from('amd64-HIGH-PARTIAL'),
  });
  const lowExpected = seedComplete(low, VERSION, 'LOW');
  const assets = createAgentAssets({ roots: [high, low] });
  for (const file of FILES) {
    assert.deepEqual(readResolved(assets, VERSION, file), expectedBuffer(lowExpected, file));
    const opened = assets.open(VERSION, file);
    assert.ok(opened, `缺少 open：${file}`);
    assert.equal(opened.filePath, resolvedPath(assets, VERSION, file));
    assert.ok(isInside(low, opened.filePath), `${file} 应来自低根`);
  }
  const upgrade = assets.resolveUpgradeAssets(VERSION, 'linux-amd64');
  assert.ok(upgrade, '低根带签名应可升级');
  assert.equal(upgrade.root, low);
  for (const filePath of [upgrade.binaryPath, upgrade.signaturePath, upgrade.manifestPath]) {
    assert.ok(isInside(low, filePath), '升级资产应来自低根');
  }
  assert.deepEqual(assets.upgradeFacts(VERSION, 'linux-amd64'), {
    sha256: sha256(lowExpected.amd),
    signature: lowExpected.sigAmd,
  });
});

test('高优先根完整但缺 .sig：公开来自高根，升级返回 null 不借用低根', (t) => {
  const high = makeRoot(t);
  const low = makeRoot(t);
  const highExpected = seedComplete(high, VERSION, 'HIGH', false);
  seedComplete(low, VERSION, 'LOW', true);
  const assets = createAgentAssets({ roots: [high, low] });
  for (const file of FILES) {
    assert.deepEqual(readResolved(assets, VERSION, file), expectedBuffer(highExpected, file));
    const opened = assets.open(VERSION, file);
    assert.ok(opened && isInside(high, opened.filePath), `${file} 应来自高根`);
  }
  assert.equal(assets.resolveUpgradeAssets(VERSION, 'linux-amd64'), null);
  assert.equal(assets.resolveUpgradeAssets(VERSION, 'linux-arm64'), null);
  assert.equal(assets.upgradeFacts(VERSION, 'linux-amd64'), null);
  assert.equal(assets.upgradeFacts(VERSION, 'linux-arm64'), null);
});

test('高优先根完整且带签名：公开与升级均来自高根，不混用低根', (t) => {
  const high = makeRoot(t);
  const low = makeRoot(t);
  const highExpected = seedComplete(high, VERSION, 'HIGH', true);
  const lowExpected = seedComplete(low, VERSION, 'LOW', true);
  const assets = createAgentAssets({ roots: [high, low] });
  for (const file of FILES) {
    assert.deepEqual(readResolved(assets, VERSION, file), expectedBuffer(highExpected, file));
    assert.ok(isInside(high, resolvedPath(assets, VERSION, file)));
  }
  const upgrade = assets.resolveUpgradeAssets(VERSION, 'linux-arm64');
  assert.ok(upgrade);
  assert.equal(upgrade.root, high);
  assert.ok(isInside(high, upgrade.binaryPath));
  assert.ok(isInside(high, upgrade.signaturePath));
  assert.ok(isInside(high, upgrade.manifestPath));
  const facts = assets.upgradeFacts(VERSION, 'linux-arm64');
  assert.deepEqual(facts, { sha256: sha256(highExpected.arm), signature: highExpected.sigArm });
  assert.notEqual(facts?.sha256, sha256(lowExpected.arm));
});

test('所有根都不完整：该版本全部公开文件 null，升级资产与 facts 为 null', (t) => {
  const high = makeRoot(t);
  const low = makeRoot(t);
  writeVersion(high, VERSION, { 'install.sh': '#!/bin/sh\n', SHA256SUMS: 'manifest' });
  writeVersion(low, VERSION, {
    'linux-amd64': Buffer.from('amd64'),
    'linux-arm64': Buffer.from('arm64'),
  });
  const assets = createAgentAssets({ roots: [high, low] });
  for (const file of FILES) {
    assert.equal(assets.resolvePath(VERSION, file), null);
    assert.equal(assets.open(VERSION, file), null);
  }
  assert.equal(assets.resolveUpgradeAssets(VERSION, 'linux-amd64'), null);
  assert.equal(assets.upgradeFacts(VERSION, 'linux-amd64'), null);
  assert.equal(assets.resolvePath('9.9.9', 'install.sh'), null);
  assert.equal(createAgentAssets({ roots: [] }).resolvePath(VERSION, 'install.sh'), null);
});

test('旧版仅 4 件公开文件：可下载且元信息正确，但不可自动升级', (t) => {
  const root = makeRoot(t);
  const expected = seedComplete(root, OLD_VERSION, 'OLD', false);
  const assets = createAgentAssets({ roots: [root] });
  for (const file of FILES) {
    assert.deepEqual(readResolved(assets, OLD_VERSION, file), expectedBuffer(expected, file));
    const opened = assets.open(OLD_VERSION, file);
    assert.ok(opened, `缺少 open：${file}`);
    assert.equal(opened.contentType, CONTENT_TYPES[file]);
    const cacheControl = file === 'SHA256SUMS' ? 'no-store' : IMMUTABLE;
    assert.equal(opened.cacheControl, cacheControl);
  }
  assert.equal(assets.resolveUpgradeAssets(OLD_VERSION, 'linux-amd64'), null);
  assert.equal(assets.upgradeFacts(OLD_VERSION, 'linux-amd64'), null);
});

test('安全检查：符号链接文件使高根整版本跳过；版本目录/根符号链接均拒绝', (t) => {
  const high = makeRoot(t);
  const low = makeRoot(t);
  const outside = makeRoot(t);
  const { files } = completeFiles('HIGH', true);
  delete files['linux-arm64'];
  writeVersion(high, VERSION, files);
  const outsideFile = path.join(outside, 'arm');
  fs.writeFileSync(outsideFile, 'OUTSIDE-SYMLINK-TARGET');
  fs.symlinkSync(outsideFile, path.join(high, VERSION, 'linux-arm64'));
  const lowExpected = seedComplete(low, VERSION, 'LOW', true);
  const selected = createAgentAssets({ roots: [high, low] });
  for (const file of FILES) {
    assert.deepEqual(readResolved(selected, VERSION, file), expectedBuffer(lowExpected, file));
  }
  const highOnly = createAgentAssets({ roots: [high] });
  for (const file of FILES) {
    assert.equal(highOnly.resolvePath(VERSION, file), null);
  }
  assert.equal(highOnly.upgradeFacts(VERSION, 'linux-amd64'), null);

  const linkVersionRoot = makeRoot(t);
  fs.symlinkSync(path.join(low, VERSION), path.join(linkVersionRoot, VERSION));
  const versionLinked = createAgentAssets({ roots: [linkVersionRoot] });
  assert.equal(versionLinked.resolvePath(VERSION, 'install.sh'), null);
  assert.equal(versionLinked.upgradeFacts(VERSION, 'linux-amd64'), null);

  const rootLink = path.join(makeRoot(t), 'root-link');
  fs.symlinkSync(low, rootLink);
  const rootLinked = createAgentAssets({ roots: [rootLink] });
  assert.equal(rootLinked.resolvePath(VERSION, 'install.sh'), null);
  assert.equal(rootLinked.resolveUpgradeAssets(VERSION, 'linux-amd64'), null);
});

test('输入边界保持：非法版本、白名单外文件名、穿越与 .sig 公开请求均 null', (t) => {
  const root = makeRoot(t);
  seedComplete(root, VERSION, 'BASE', true);
  const assets = createAgentAssets({ roots: [root] });
  const badVersions = [
    `${VERSION}-alpha.1`,
    `v${VERSION}`,
    `${VERSION}.0`,
    VERSION.split('.').slice(0, 2).join('.'),
    `${VERSION}/../${VERSION}`,
  ];
  for (const version of badVersions) {
    assert.equal(assets.resolvePath(version, 'install.sh'), null);
    assert.equal(assets.open(version, 'install.sh'), null);
    assert.equal(assets.resolveUpgradeAssets(version, 'linux-amd64'), null);
  }
  const badFiles = [
    'linux-amd64.sig',
    'linux-arm64.sig',
    '../secret',
    'foo',
    'install.sh/..',
    'SHA256SUMS.bak',
  ];
  for (const file of badFiles) {
    assert.equal(assets.resolvePath(VERSION, file), null);
    assert.equal(assets.open(VERSION, file), null);
  }
  const badArches = ['linux-amd64.sig', 'riscv64', '../linux-amd64'];
  for (const arch of badArches) {
    assert.equal(assets.resolveUpgradeAssets(VERSION, arch), null);
    assert.equal(assets.upgradeFacts(VERSION, arch), null);
  }
});

test('facts 缓存随选定根切换重算：不复用低根结果，补齐签名后切回高根', (t) => {
  const high = makeRoot(t);
  const low = makeRoot(t);
  const lowExpected = seedComplete(low, VERSION, 'LOW', true);
  const highNoSig = completeFiles('HIGH', false);
  const highSig = completeFiles('HIGH', true);
  writeVersion(high, VERSION, {
    'install.sh': highNoSig.expected.install,
    SHA256SUMS: highNoSig.expected.manifest,
    'linux-amd64': highNoSig.expected.amd,
  });
  const assets = createAgentAssets({ roots: [high, low] });
  assert.deepEqual(assets.upgradeFacts(VERSION, 'linux-amd64'), {
    sha256: sha256(lowExpected.amd),
    signature: lowExpected.sigAmd,
  });
  writeVersion(high, VERSION, highNoSig.files);
  assert.equal(assets.resolveUpgradeAssets(VERSION, 'linux-amd64'), null);
  assert.equal(assets.upgradeFacts(VERSION, 'linux-amd64'), null);
  fs.writeFileSync(path.join(high, VERSION, 'linux-amd64.sig'), highSig.expected.sigAmd);
  fs.writeFileSync(path.join(high, VERSION, 'linux-arm64.sig'), highSig.expected.sigArm);
  assert.deepEqual(assets.upgradeFacts(VERSION, 'linux-amd64'), {
    sha256: sha256(highSig.expected.amd),
    signature: highSig.expected.sigAmd,
  });
  fs.rmSync(path.join(high, VERSION, 'linux-arm64'));
  assert.deepEqual(assets.upgradeFacts(VERSION, 'linux-amd64'), {
    sha256: sha256(lowExpected.amd),
    signature: lowExpected.sigAmd,
  });
});
