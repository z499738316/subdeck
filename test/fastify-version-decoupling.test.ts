import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AGENT_VERSION,
  isAgentVersion,
  AGENT_VERSION_PATTERN,
} from '../src/shared/agent-version.js';
import { VERSION } from '../src/infra/config.js';
import { buildInstallCommands } from '../src/modules/monitor-hosts/install-command.js';
import { buildInstallBootstrap } from '../src/modules/monitor-hosts/install-script.js';

/*
 * AC-10 / R8 / T12：应用版本与采集器版本解耦。
 * 采集器版本固定严格三段；应用预发布版本不得进入采集器路径/安装命令/升级比较。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('采集器版本为严格三段且与应用版本解耦', () => {
  assert.match(AGENT_VERSION, AGENT_VERSION_PATTERN);
  assert.equal(isAgentVersion(AGENT_VERSION), true);
  assert.equal(isAgentVersion(`${AGENT_VERSION}-alpha.1`), false);
  assert.equal(isAgentVersion(`${AGENT_VERSION}+build.1`), false);
  assert.equal(VERSION, pkg.version, '应用版本仍以 package.json 为唯一来源');
  if (isAgentVersion(pkg.version)) {
    assert.equal(AGENT_VERSION, pkg.version, '正式版采集器版本必须与应用版本一致');
  } else {
    assert.notEqual(AGENT_VERSION, pkg.version, '预发布应用版本不得当作采集器版本');
  }
});

test('AGENT_VERSION 不读取 package.json / 不与应用版本混用', () => {
  const source = read('src/shared/agent-version.ts');
  assert.doesNotMatch(source, /readFileSync|from ['"][^'"]*infra\/config\.js/);
  assert.match(source, /export const AGENT_VERSION = '\d+\.\d+\.\d+'/);
});

test('安装命令默认使用 AGENT_VERSION，不使用应用预发布版本', () => {
  const commands = buildInstallCommands({
    base: 'https://panel.example.com',
    token: 'hk_' + 'a'.repeat(32),
  });
  assert.equal(commands.version, AGENT_VERSION);
  assert.ok(commands.root.includes(`/api/v1/host/agent/${AGENT_VERSION}/install.sh`));
  assert.ok(commands.root.includes(`/api/v1/host/agent/${AGENT_VERSION}/SHA256SUMS`));
  if (!isAgentVersion(pkg.version)) {
    assert.ok(!commands.root.includes(pkg.version), '安装命令不得包含应用预发布版本');
  }
  const bootstrap = buildInstallBootstrap({
    base: 'https://panel.example.com',
    token: 'hk_' + 'a'.repeat(32),
    pingTarget: '223.5.5.5',
  });
  assert.ok(bootstrap.includes(`/api/v1/host/agent/${AGENT_VERSION}/`));
});

test('采集器相关模块与构建脚本统一使用 AGENT_VERSION', () => {
  const files = [
    'src/modules/monitor-hosts/install-command.js',
    'src/modules/monitor-hosts/install-script.js',
  ];
  for (const file of files) {
    const source = read(file);
    assert.match(source, /AGENT_VERSION/, `${file} 必须使用 AGENT_VERSION`);
    assert.doesNotMatch(source, /\bVERSION\b/, `${file} 不得残留应用版本 VERSION`);
    assert.doesNotMatch(source, /infra\/config\.js/, `${file} 不得从应用配置取采集器版本`);
  }
  const buildAgent = read('scripts/build-agent.mjs');
  assert.match(buildAgent, /AGENT_VERSION/);
  assert.doesNotMatch(buildAgent, /pkg\.version|packageVersion/);
  // 批次 2：版本单一来源为 dist 产物（agent-version.ts 经 tsc 生成），
  // 不得直接 import 源码 .ts 或保留源码 .js 兜底。
  assert.match(buildAgent, /\.\.\/dist\/src\/shared\/agent-version\.js/);
  assert.doesNotMatch(buildAgent, /\.\.\/src\/shared\/agent-version/);
  assert.match(buildAgent, /npm run build:backend/);
  assert.equal(read('src/infra/config.ts').includes('AGENT_VERSION'), false);
});
