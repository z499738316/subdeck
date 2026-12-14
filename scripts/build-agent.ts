#!/usr/bin/env node
/*
 * 构建 Sub-Deck 主机采集器（Go，静态、无 CGO）。
 *
 * - 固定 Go 工具链 go1.25.5 linux-amd64，下载后先校验 SHA-256 再解压复用；
 * - 产物写入 public/agent/<AGENT_VERSION>/，恰好 linux-amd64、linux-arm64、
 *   install.sh、SHA256SUMS 四个文件；
 * - 默认构建；`--test` 只运行 `go test ./...`。
 *
 * 注意：public/ 会被 Vite 的 emptyOutDir 清空，发布流程必须在 build:web 之后执行本脚本。
 * 版本来源只有构建后的 dist 产物（src/shared/agent-version.ts 由 tsc 生成），
 * 不直接 import TS 源码；正式构建前必须已运行 `npm run build:backend`。
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT_DIR = path.join(ROOT, 'agent');
const TRUST_SOURCE = path.join(AGENT_DIR, 'upgrade_trust.go');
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
const SIGNATURE_NAMES = ARTIFACT_NAMES.map((name) => `${name}.sig`);
const MANIFEST_NAMES = ['install.sh', ...ARTIFACT_NAMES];
const PUBLIC_KEY_PATTERN = /embeddedPublicKeyB64\s*=\s*"([A-Za-z0-9+/=]+)"/;

function sha256File(file: string): string {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

const AGENT_VERSION_MODULE = '../dist/src/shared/agent-version.js';

// 版本单一来源：只读 tsc 构建产物，不直接 import .ts、不保留源码 JS 兜底。
// 缺 dist 时失败关闭并提示先构建，避免静默回落到 package.json 或旧产物。
async function loadAgentVersionModule() {
  if (!fs.existsSync(new URL(AGENT_VERSION_MODULE, import.meta.url))) {
    throw new Error(
      `缺少构建产物 dist/src/shared/agent-version.js；请先运行 npm run build:backend`,
    );
  }
  return import(AGENT_VERSION_MODULE);
}

async function agentVersion() {
  const { AGENT_VERSION, isAgentVersion } = await loadAgentVersionModule();
  // 与产物下载路由/安装命令同一口径：只接受严格 x.y.z，且与应用版本解耦。
  if (!isAgentVersion(AGENT_VERSION)) {
    throw new Error('AGENT_VERSION 必须是 x.y.z（采集器产物路径不支持预发布/构建元数据）');
  }
  return AGENT_VERSION;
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

async function downloadToolchain(archive: string): Promise<void> {
  let lastError: Error = new Error('Go 工具链下载失败');
  // 托管 runner 到 go.dev/dl.google.com 偶发瞬时断连；下载+校验整体重试，避免 CI 单次抖动。
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(GO_DIST_URL, {
        redirect: 'follow',
        signal: AbortSignal.timeout(300000),
      });
      if (!response.ok || !response.body) {
        throw new Error(`Go 工具链下载失败：HTTP ${response.status}`);
      }
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
        fs.createWriteStream(archive, { mode: 0o600 }),
      );
      const actual = sha256File(archive);
      if (actual !== GO_DIST_SHA256) {
        throw new Error('Go 工具链 SHA-256 校验失败，拒绝解压');
      }
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      fs.rmSync(archive, { force: true });
      if (attempt < 3) {
        console.log(`Go 工具链下载失败（第 ${attempt}/3 次）：${lastError.message}，稍后重试...`);
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      }
    }
  }
  throw lastError;
}

function extractToolchain(archive: string): void {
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
function pruneToolchainAssets(dir: string): void {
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

function goEnv(arch: string) {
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

function runGo(args: string[], arch: string, extra = {}) {
  execFileSync(GO_BIN, args, {
    cwd: AGENT_DIR,
    stdio: 'inherit',
    env: { ...goEnv(arch), ...extra },
  });
}

function buildBinary(
  goarch: string,
  output: string,
  version: string,
  publicKeyOverride: string,
): void {
  const keyFlag = publicKeyOverride ? ` -X main.embeddedPublicKeyB64=${publicKeyOverride}` : '';
  const ldflags = `-s -w -buildid= -X main.version=${version}${keyFlag}`;
  runGo(['build', '-trimpath', '-buildvcs=false', '-ldflags', ldflags, '-o', output, '.'], goarch);
  fs.chmodSync(output, 0o755);
}

function readEmbeddedPublicKey() {
  if (!fs.existsSync(TRUST_SOURCE)) {
    throw new Error('缺少 agent/upgrade_trust.go（生产公钥内置文件）');
  }
  const match = PUBLIC_KEY_PATTERN.exec(fs.readFileSync(TRUST_SOURCE, 'utf8'));
  if (!match) throw new Error('agent/upgrade_trust.go 未找到 embeddedPublicKeyB64 常量');
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.length !== 32 || bytes.toString('base64') !== match[1]) {
    throw new Error('内置公钥不是合法 32 字节 base64 Ed25519 公钥');
  }
  return match[1];
}

function publicKeyBase64(privateKey: KeyObject): string {
  const der = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const raw = der.subarray(der.length - 32);
  if (raw.length !== 32) throw new Error('无法从签名 key 导出 Ed25519 公钥');
  return raw.toString('base64');
}

/**
 * 解析签名计划。私钥只从仓库外 600 文件读取（BuildKit secret 也是文件挂载），
 * 不进入 argv/环境值/构建日志；缺 key 或与源码内置生产公钥不一致一律失败。
 * 只有显式 `AGENT_TEST_BUILD=1` 才允许用测试公钥构建（ldflags 覆盖），且测试
 * 公钥不得等于生产公钥、必须与本次签名 key 一致。
 */
function resolveSigningPlan() {
  const keyPath = String(process.env.AGENT_SIGNING_KEY || '').trim();
  if (!keyPath) {
    throw new Error('缺少签名私钥：请以 AGENT_SIGNING_KEY=<仓库外 600 文件路径> 构建');
  }
  const resolved = path.resolve(keyPath);
  if (resolved === ROOT || resolved.startsWith(`${ROOT}${path.sep}`)) {
    throw new Error('签名私钥必须位于仓库外');
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
    throw new Error('签名私钥必须是 600 普通文件（不得有组/其他权限位）');
  }
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: fs.readFileSync(resolved), format: 'pem' });
  } catch {
    throw new Error('签名私钥无法解析（需 Ed25519 PEM）');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('签名私钥必须为 Ed25519');
  }
  const derived = publicKeyBase64(privateKey);
  const productionPublicKey = readEmbeddedPublicKey();
  const testOverride = String(process.env.AGENT_TEST_PUBLIC_KEY_B64 || '').trim();
  if (process.env.AGENT_TEST_BUILD === '1') {
    if (!testOverride) throw new Error('测试构建必须提供 AGENT_TEST_PUBLIC_KEY_B64');
    if (derived !== testOverride) throw new Error('测试签名 key 与测试公钥不一致');
    if (derived === productionPublicKey) throw new Error('测试公钥不得等于生产公钥');
    return { privateKey, publicKeyOverride: testOverride, publicKey: derived, testBuild: true };
  }
  if (derived !== productionPublicKey) {
    throw new Error('签名 key 与 agent/upgrade_trust.go 内置生产公钥不一致');
  }
  return { privateKey, publicKeyOverride: '', publicKey: derived, testBuild: false };
}

function signatureFingerprint(publicKeyBase64Text: string): string {
  return createHash('sha256').update(Buffer.from(publicKeyBase64Text, 'base64')).digest('hex');
}

function writeSignatures(staging: string, privateKey: KeyObject): void {
  for (const name of ARTIFACT_NAMES) {
    const signature = sign(null, fs.readFileSync(path.join(staging, name)), privateKey);
    const file = path.join(staging, `${name}.sig`);
    fs.writeFileSync(file, `${signature.toString('base64')}\n`, { mode: 0o644 });
    fs.chmodSync(file, 0o644);
  }
}

function writeManifest(staging: string): string[] {
  const lines = MANIFEST_NAMES.map((name) => {
    const file = path.join(staging, name);
    return `${sha256File(file)}  ${name}`;
  });
  const manifest = path.join(staging, 'SHA256SUMS');
  fs.writeFileSync(manifest, `${lines.join('\n')}\n`, { mode: 0o644 });
  fs.chmodSync(manifest, 0o644);
  return lines;
}

function publish(staging: string, outDir: string): void {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  try {
    fs.renameSync(staging, outDir);
  } catch {
    fs.cpSync(staging, outDir, { recursive: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function build(version: string): Promise<void> {
  const plan = resolveSigningPlan();
  const staging = path.join(CACHE_DIR, `build-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    runGo(['mod', 'verify'], 'amd64');
    for (const arch of ARCHITECTURES) {
      buildBinary(arch.goarch, path.join(staging, arch.name), version, plan.publicKeyOverride);
    }
    const installScript = path.join(AGENT_DIR, 'install.sh');
    fs.copyFileSync(installScript, path.join(staging, 'install.sh'));
    fs.chmodSync(path.join(staging, 'install.sh'), 0o755);
    writeSignatures(staging, plan.privateKey);
    const files = writeManifest(staging);
    const outDir = path.join(ROOT, 'public', 'agent', version);
    publish(staging, outDir);
    console.log(
      `产物目录：public/agent/${version}/（${MANIFEST_NAMES.length + 1 + SIGNATURE_NAMES.length} 个文件）`,
    );
    for (const line of files) console.log(line);
    console.log('SHA256SUMS');
    console.log(`公钥指纹：${signatureFingerprint(plan.publicKey)}`);
    if (plan.testBuild) console.log('注意：本次为测试公钥构建，不用于生产发布');
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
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
  await build(await agentVersion());
}

main().catch((error) => {
  console.error(`build-agent 失败：${error.message}`);
  process.exit(1);
});
