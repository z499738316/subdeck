/*
 * 安装/卸载命令生成（纯函数）：
 * - 一条可粘贴 POSIX sh 片段，mktemp -d + umask 077 + trap 清理；
 * - 下载 install.sh 与 SHA256SUMS 到临时文件，sha256sum（无则 openssl）校验后才执行；
 * - 只接受 HTTPS URL；curl 固定 --proto '=https' --proto-redir '=https' --max-redirs 0，
 *   wget 必须支持 --https-only/--max-redirect=0；能力不足拒绝，不使用 -k；
 * - 空文件/清单缺条目立即非零退出；
 * - token 只经 stdin 传递（命令文本里只出现一次），sudo 形态用 sudo env；
 * - 卸载命令不含 token；base 非法一律 400；所有片段通过 sh -n。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HttpError } from '../src/errors.js';
import { VERSION } from '../src/infra/config.js';
import { isAgentVersion } from '../src/shared/agent-version.js';
import {
  buildInstallCommands,
  normalizeInstallBase,
} from '../src/modules/monitor-hosts/install-command.js';

const TOKEN = `hk_${'a'.repeat(32)}`;

function assertBadBase(raw) {
  assert.throws(
    () => normalizeInstallBase(raw),
    (error) => error instanceof HttpError && error.status === 400,
    `应拒绝：${String(raw)}`,
  );
}

test('HTTPS 安装命令：先下载校验后执行、token 只经 stdin、无 curl|sh', () => {
  const base = 'https://panel.example.com/deck';
  const commands = buildInstallCommands({ base, token: TOKEN, version: '9.9.9' });
  assert.equal(commands.version, '9.9.9');
  for (const key of ['root', 'sudo', 'uninstall']) {
    assert.equal(typeof commands[key], 'string');
    assert.ok(commands[key].startsWith('( '));
    assert.ok(commands[key].endsWith(')'));
    assert.match(commands[key], /mktemp -d/);
    assert.match(commands[key], /umask 077/);
    assert.match(commands[key], /trap 'rm -rf "\$d"'/);
    assert.match(commands[key], /dl\(\)\{/);
    assert.match(
      commands[key],
      /curl -fsSL --proto '=https' --proto-redir '=https' --max-redirs 0/,
    );
    assert.match(commands[key], /wget --https-only --max-redirect=0/);
    assert.match(commands[key], /wget --help 2>&1 \| grep -q -- --https-only/);
    assert.doesNotMatch(commands[key], /uclient-fetch/);
    assert.match(commands[key], /\[ -s install\.sh \]/);
    assert.match(commands[key], /\[ -s SHA256SUMS \]/);
    assert.match(commands[key], /grep -q ' install\.sh\$' SHA256SUMS/);
    assert.match(commands[key], /grep ' install\.sh\$' SHA256SUMS \| sha256sum -c -/);
    assert.match(commands[key], /openssl dgst -sha256 -r install\.sh/);
    assert.doesNotMatch(commands[key], /\bcurl\b[^;|]*\|\s*sh/);
    assert.doesNotMatch(commands[key], /(^|\s)-k(\s|$)|--insecure|no-check-certificate/);
    assert.ok(
      commands[key].includes(`${base}/api/host/agent/9.9.9/install.sh`),
      '版本化安装脚本地址',
    );
    assert.ok(commands[key].includes(`${base}/api/host/agent/9.9.9/SHA256SUMS`));
  }
  assert.equal(commands.root.split(TOKEN).length - 1, 1);
  assert.match(commands.root, /printf '%s' 'hk_[A-Za-z0-9]+' \| SUBDECK_AGENT_BASE_URL=/);
  assert.match(commands.root, /SUBDECK_AGENT_VERSION='9\.9\.9' sh "\$d\/install\.sh"/);
  assert.doesNotMatch(commands.root, /sudo/);
  assert.equal(commands.sudo.split(TOKEN).length - 1, 1);
  assert.match(commands.sudo, /printf '%s' 'hk_[A-Za-z0-9]+' \| sudo env SUBDECK_AGENT_BASE_URL=/);
  assert.match(commands.sudo, /sudo env .* sh -c /);
  assert.equal(commands.uninstall.includes(TOKEN), false);
  assert.match(commands.uninstall, /sh "\$d\/install\.sh" --uninstall/);
});

test('HTTP base 仍拒绝非 HTTPS 下载；片段通过 sh -n 且执行前失败', () => {
  const commands = buildInstallCommands({
    base: 'http://10.0.0.1:8080/deck',
    token: TOKEN,
    version: '9.9.9',
  });
  assert.match(commands.root, /拒绝非 HTTPS 下载/);
  assert.doesNotMatch(commands.root, /--proto '=http,https'/);
  assert.doesNotMatch(commands.root, /uclient-fetch/);
  assert.doesNotMatch(commands.root, /-k\b/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-sh-'));
  try {
    const file = path.join(dir, 'commands.sh');
    fs.writeFileSync(file, `${commands.root}\n${commands.sudo}\n${commands.uninstall}\n`);
    const syntax = spawnSync('sh', ['-n', file], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    // 非 HTTPS 命令在下载阶段直接失败，不执行安装脚本。
    const run = spawnSync('sh', ['-c', commands.root], { encoding: 'utf8', timeout: 15_000 });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /拒绝非 HTTPS 下载/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTPS 命令：下载工具无法证明强制 HTTPS 能力时拒绝，不降级', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-dl-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  try {
    for (const name of ['mktemp', 'rm']) {
      const source = spawnSync('sh', ['-c', `command -v ${name}`], {
        encoding: 'utf8',
      }).stdout?.trim();
      assert.ok(source, `宿主缺少 ${name}`);
      fs.symlinkSync(source, path.join(bin, name));
    }
    for (const name of ['curl', 'wget']) {
      const file = path.join(bin, name);
      fs.writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      fs.chmodSync(file, 0o755);
    }
    const commands = buildInstallCommands({
      base: 'https://panel.example.com',
      token: TOKEN,
      version: '9.9.9',
    });
    const result = spawnSync('/bin/sh', ['-c', commands.root], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, PATH: bin },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /curl 或 GNU wget|未找到支持强制 HTTPS/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('默认版本取 package.json；非法 token/version 拒绝', () => {
  const commands = buildInstallCommands({ base: 'https://panel.example.com', token: TOKEN });
  assert.equal(commands.version, VERSION);
  assert.throws(() => buildInstallCommands({ base: 'https://a.example', token: 'hk_short' }));
  assert.throws(() => buildInstallCommands({ base: 'https://a.example', token: `${TOKEN}' ; id` }));
  assert.throws(() =>
    buildInstallCommands({ base: 'https://a.example', token: TOKEN, version: '1.2.3;rm' }),
  );
  // C-10：构建/路由/安装命令统一为严格 x.y.z，预发布与构建元数据不生成命令。
  for (const version of ['1.2', '1.2.3-rc1', '1.2.3+build.4', 'v1.2.3']) {
    assert.throws(
      () => buildInstallCommands({ base: 'https://a.example', token: TOKEN, version }),
      `应拒绝版本 ${version}`,
    );
  }
});

test('采集器版本格式统一为严格 x.y.z（构建/路由/安装命令同口径）', () => {
  for (const value of ['0.0.0', '2.7.4', '10.20.30']) assert.equal(isAgentVersion(value), true);
  for (const value of ['2.7', '2.7.4-rc1', '2.7.4+build', 'v2.7.4', '', 2.7, null]) {
    assert.equal(isAgentVersion(value), false, `应拒绝 ${String(value)}`);
  }
  assert.equal(isAgentVersion(VERSION), true, 'package.json 版本必须可用于采集器产物路径');
});

test('normalizeInstallBase 白名单与规范化', () => {
  assert.equal(normalizeInstallBase('https://example.com'), 'https://example.com');
  assert.equal(normalizeInstallBase('https://example.com/deck/'), 'https://example.com/deck');
  assert.equal(normalizeInstallBase('http://10.0.0.1:8080/deck'), 'http://10.0.0.1:8080/deck');
  assert.equal(normalizeInstallBase('https://[2001:db8::1]/deck'), 'https://[2001:db8::1]/deck');

  const invalid = [
    '',
    '   ',
    'example.com',
    'ftp://example.com',
    'https://user:pass@example.com',
    'https://example.com/?a=1',
    'https://example.com/#x',
    'https://example.com/deck/../evil',
    'https://example.com/%2e%2e/evil',
    "https://example.com'/deck",
    'https://example.com/a b',
    'https://example.com/a;b',
    'https://example.com/`id`',
    'https://example.com/<x>',
    'https://example.com\\deck',
  ];
  for (const raw of invalid) assertBadBase(raw);
  assertBadBase(42);
  assertBadBase(null);
});
