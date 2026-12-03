#!/usr/bin/env node
/*
 * 构建 Sub-Deck 主机采集器（Go，静态、无 CGO）。
 *
 * - 固定 Go 工具链 go1.25.5 linux-amd64，下载后先校验 SHA-256 再解压复用；
 * - 产物写入 public/agent/<package.json version>/，恰好 linux-amd64、linux-arm64、
 *   install.sh、SHA256SUMS 四个文件；
 * - 默认构建；`--test` 只运行 `go test ./...`。
 *
 * 注意：public/ 会被 Vite 的 emptyOutDir 清空，发布流程必须在 build:web 之后执行本脚本。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isAgentVersion } from '../src/shared/agent-version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT_DIR = path.join(ROOT, 'agent');
const CACHE_DIR = path.join(ROOT, '.cache', 'go-toolchain');
const GO_VERSION = 'go1.25.5';
const GO_DIST_SHA256 = '9e9b755d63b36acf30c12a9a3fc379243714c1c6d3dd72861da637f336ebb35b';
const GO_DIST_URL = `https://go.dev/dl/${GO_VERSION}.linux-amd64.tar.gz`;
const GO_ROOT = path.join(CACHE_DIR, GO_VERSION);
const GO_BIN = path.join(GO_ROOT, 'bin', 'go');
const ARCHITECTURES = [
  { goarch: 'amd64', name: 'linux-amd64' },
  { goarch: 'arm64', name: 'linux-arm64' },
];
const ARTIFACT_NAMES = ARCHITECTURES.map((entry) => entry.name);
const MANIFEST_NAMES = ['install.sh', ...ARTIFACT_NAMES];

function sha256File(file) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function packageVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  // 与产物下载路由/安装命令同一口径：只接受严格 x.y.z。
  if (!isAgentVersion(pkg.version)) {
    throw new Error('package.json version 必须是 x.y.z（采集器产物路径不支持预发布/构建元数据）');
  }
  return pkg.version;
}

function prepareCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  // 构建缓存不落在 .gitignore 覆盖范围时，用嵌套 .gitignore 保证不会被误提交。
  const ignore = path.join(ROOT, '.cache', '.gitignore');
  if (!fs.existsSync(ignore)) {
    fs.writeFileSync(ignore, '*\n');
  }
}

function toolchainMatches() {
  try {
    const output = execFileSync(GO_BIN, ['version'], { encoding: 'utf8' });
    return output.trim() === `go version ${GO_VERSION} linux/amd64`;
  } catch {
    return false;
  }
}

async function downloadToolchain(archive) {
  const response = await fetch(GO_DIST_URL, {
    redirect: 'follow',
    signal: AbortSignal.timeout(300000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Go 工具链下载失败：HTTP ${response.status}`);
  }
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(archive, { mode: 0o600 }));
  const actual = sha256File(archive);
  if (actual !== GO_DIST_SHA256) {
    fs.rmSync(archive, { force: true });
    throw new Error('Go 工具链 SHA-256 校验失败，拒绝解压');
  }
}

function extractToolchain(archive) {
  const extractDir = path.join(CACHE_DIR, `.extract-${process.pid}`);
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  try {
    execFileSync('tar', ['-xzf', archive, '-C', extractDir], { stdio: 'inherit' });
    const extracted = path.join(extractDir, 'go');
    if (!fs.existsSync(path.join(extracted, 'bin', 'go'))) {
      throw new Error('Go 工具链压缩包结构异常');
    }
    fs.rmSync(GO_ROOT, { recursive: true, force: true });
    fs.renameSync(extracted, GO_ROOT);
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
}

const PRUNE_EXTENSIONS = ['.md', '.js', '.mjs', '.ts', '.tsx'];

// Go 发行版自带的文档/前端资源不是构建输入，但会被仓库级 docs:check 与 eslint 扫描到；
// 构建缓存不参与门禁，因此在解压/复用后统一清理。
function pruneToolchainAssets(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      pruneToolchainAssets(full);
    } else if (PRUNE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      fs.rmSync(full, { force: true });
    }
  }
}

async function ensureToolchain() {
  if (toolchainMatches()) {
    pruneToolchainAssets(GO_ROOT);
    return;
  }
  fs.rmSync(GO_ROOT, { recursive: true, force: true });
  const archive = path.join(CACHE_DIR, `.download-${process.pid}.tar.gz`);
  console.log(`下载固定 Go 工具链 ${GO_VERSION}（linux-amd64）...`);
  try {
    await downloadToolchain(archive);
    console.log('Go 工具链 SHA-256 校验通过，解压...');
    extractToolchain(archive);
  } finally {
    fs.rmSync(archive, { force: true });
  }
  if (!toolchainMatches()) {
    throw new Error('Go 工具链解压后版本不匹配');
  }
  pruneToolchainAssets(GO_ROOT);
}

function goEnv(arch) {
  return {
    ...process.env,
    GOTOOLCHAIN: 'local',
    GOPROXY: 'off',
    GOFLAGS: '',
    GOENV: 'off',
    GOWORK: 'off',
    GOEXPERIMENT: '',
    GOAMD64: 'v1',
    CGO_ENABLED: '0',
    GOOS: 'linux',
    GOARCH: arch,
    GOROOT: GO_ROOT,
    GOPATH: path.join(CACHE_DIR, 'gopath'),
    GOMODCACHE: path.join(CACHE_DIR, 'gopath', 'pkg', 'mod'),
    GOCACHE: path.join(CACHE_DIR, 'gocache'),
    HOME: process.env.HOME || CACHE_DIR,
    SOURCE_DATE_EPOCH: '0',
    TZ: 'UTC',
    LANG: 'C',
    LC_ALL: 'C',
  };
}

function runGo(args, arch, extra = {}) {
  execFileSync(GO_BIN, args, {
    cwd: AGENT_DIR,
    stdio: 'inherit',
    env: { ...goEnv(arch), ...extra },
  });
}

function buildBinary(goarch, output, version) {
  const ldflags = `-s -w -buildid= -X main.version=${version}`;
  runGo(['build', '-trimpath', '-buildvcs=false', '-ldflags', ldflags, '-o', output, '.'], goarch);
  fs.chmodSync(output, 0o755);
}

function writeManifest(staging) {
  const lines = MANIFEST_NAMES.map((name) => {
    const file = path.join(staging, name);
    return `${sha256File(file)}  ${name}`;
  });
  const manifest = path.join(staging, 'SHA256SUMS');
  fs.writeFileSync(manifest, `${lines.join('\n')}\n`, { mode: 0o644 });
  fs.chmodSync(manifest, 0o644);
  return lines;
}

function publish(staging, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  try {
    fs.renameSync(staging, outDir);
  } catch {
    fs.cpSync(staging, outDir, { recursive: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function build(version) {
  const staging = path.join(CACHE_DIR, `build-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    runGo(['mod', 'verify'], 'amd64');
    for (const arch of ARCHITECTURES) {
      buildBinary(arch.goarch, path.join(staging, arch.name), version);
    }
    const installScript = path.join(AGENT_DIR, 'install.sh');
    fs.copyFileSync(installScript, path.join(staging, 'install.sh'));
    fs.chmodSync(path.join(staging, 'install.sh'), 0o755);
    const files = writeManifest(staging);
    const outDir = path.join(ROOT, 'public', 'agent', version);
    publish(staging, outDir);
    console.log(`产物目录：public/agent/${version}/`);
    for (const line of files) console.log(line);
    console.log('SHA256SUMS');
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('构建机必须是 linux-amd64（固定工具链为 linux-amd64）');
  }
  prepareCacheDir();
  await ensureToolchain();
  const args = process.argv.slice(2);
  for (const arg of args) {
    if (arg !== '--test') throw new Error(`未知参数：${arg}`);
  }
  if (args.includes('--test')) {
    runGo(['mod', 'verify'], 'amd64');
    runGo(['test', './...'], 'amd64');
    console.log('go test ./... 通过');
    return;
  }
  await build(packageVersion());
}

main().catch((error) => {
  console.error(`build-agent 失败：${error.message}`);
  process.exit(1);
});
