/*
 * 安装/卸载命令生成（纯函数）：
 * - 一条可粘贴 POSIX sh 片段，mktemp -d + umask 077 + trap 清理；
 * - 下载 install.sh 与 SHA256SUMS 到临时文件，sha256sum（无则 openssl）校验后才执行；
 * - HTTPS base 固定 --proto '=https' --proto-redir '=https'，不使用 -k；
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
    assert.match(commands[key], /curl -fsSL --proto '=https' --proto-redir '=https'/);
    assert.match(commands[key], /wget -q -O/);
    assert.match(commands[key], /uclient-fetch -q -O/);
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

test('HTTP base 不添加 https proto 限制；片段通过 sh -n', () => {
  const commands = buildInstallCommands({
    base: 'http://10.0.0.1:8080/deck',
    token: TOKEN,
    version: '9.9.9',
  });
  assert.doesNotMatch(commands.root, /--proto/);
  assert.doesNotMatch(commands.root, /-k\b/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-sh-'));
  try {
    const file = path.join(dir, 'commands.sh');
    fs.writeFileSync(file, `${commands.root}\n${commands.sudo}\n${commands.uninstall}\n`);
    const result = spawnSync('sh', ['-n', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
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
