/* 受控一次性 npm ci（仅安装/升级阶段）：lockfile 校验、最小环境、超时与体积/文件数上限。 */
import { spawn as realSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pluginError } from './errors.js';
import { treeStats } from './archive.js';
import { readJsonFile, rejectNpmrc } from './paths.js';
import { normalizeRegistry, prodDependencySpecs, validateLockRecord } from './package-types.js';
import { NPM_INSTALL_TIMEOUT_MS, VERSION_MAX_BYTES, VERSION_MAX_FILES } from './types.js';

type SpawnImpl = typeof realSpawn;

export interface NpmInstallOptions {
  registry?: string;
  timeoutMs?: number;
  spawnImpl?: SpawnImpl;
  tmpRoot?: string;
}

export interface DependencyDecision {
  needsInstall: boolean;
  lockfileSha256: string | null;
  packageJsonPresent: boolean;
}

export function inspectDependencies(
  packageRoot: string,
  registryValue?: string,
): DependencyDecision {
  rejectNpmrc(packageRoot);
  const pkgPath = path.join(packageRoot, 'package.json');
  let pkgStat: fs.Stats | null;
  try {
    pkgStat = fs.lstatSync(pkgPath);
  } catch {
    pkgStat = null;
  }
  if (!pkgStat) return { needsInstall: false, lockfileSha256: null, packageJsonPresent: false };
  if (pkgStat.isSymbolicLink() || !pkgStat.isFile()) {
    throw pluginError('invalid_package', { message: 'package.json 必须是普通文件' });
  }
  const pkg = readJsonFile(pkgPath);
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw pluginError('invalid_package', { message: 'package.json 必须是对象' });
  }
  const pkgRecord = pkg as Record<string, unknown>;
  if (pkgRecord.workspaces !== undefined || pkgRecord.overrides !== undefined) {
    throw pluginError('invalid_package', {
      message: 'package.json 不允许声明 workspaces 或 overrides',
    });
  }
  const specs = prodDependencySpecs(pkgRecord);
  if (specs.length === 0)
    return { needsInstall: false, lockfileSha256: null, packageJsonPresent: true };
  const lockPath = path.join(packageRoot, 'package-lock.json');
  let lockStat: fs.Stats;
  try {
    lockStat = fs.lstatSync(lockPath);
  } catch {
    throw pluginError('dependency_install_failed', { message: '缺少 package-lock.json' });
  }
  if (lockStat.isSymbolicLink() || !lockStat.isFile()) {
    throw pluginError('invalid_package', { message: 'package-lock.json 必须是普通文件' });
  }
  const lockBytes = fs.readFileSync(lockPath);
  const lock = readJsonFile(lockPath);
  if (!lock || typeof lock !== 'object' || Array.isArray(lock)) {
    throw pluginError('dependency_install_failed', { message: 'package-lock.json 格式无效' });
  }
  const lockRecord = lock as Record<string, unknown>;
  const registry = normalizeRegistry(registryValue);
  validateLockRecord(lockRecord, registry);
  return {
    needsInstall: true,
    lockfileSha256: crypto.createHash('sha256').update(lockBytes).digest('hex'),
    packageJsonPresent: true,
  };
}

function npmCliPath(): string {
  return path.resolve(
    path.dirname(process.execPath),
    '..',
    'lib',
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );
}

function writeEmptyFile(target: string): void {
  fs.writeFileSync(target, '', { mode: 0o600 });
  fs.chmodSync(target, 0o600);
}

function buildNpmEnv(workDir: string, registry: URL): Record<string, string> {
  const home = path.join(workDir, 'home');
  const cache = path.join(workDir, 'cache');
  const tmp = path.join(workDir, 'tmp');
  const userConfig = path.join(workDir, 'empty-user.npmrc');
  const globalConfig = path.join(workDir, 'empty-global.npmrc');
  for (const dir of [home, cache, tmp]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeEmptyFile(userConfig);
  writeEmptyFile(globalConfig);
  return {
    PATH: path.dirname(process.execPath),
    HOME: home,
    TMPDIR: tmp,
    npm_config_cache: cache,
    npm_config_userconfig: userConfig,
    npm_config_globalconfig: globalConfig,
    npm_config_registry: registry.href,
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_progress: 'false',
    npm_config_loglevel: 'error',
  };
}

interface SpawnedChild {
  pid?: number;
  stdout?: { on(event: string, listener: (chunk: unknown) => void): unknown } | null;
  stderr?: { on(event: string, listener: (chunk: unknown) => void): unknown } | null;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  kill(signal?: string): unknown;
}

function killTree(child: SpawnedChild): void {
  const pid = child.pid;
  if (process.platform !== 'win32' && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

export async function runNpmCi(
  stagingDir: string,
  options: NpmInstallOptions = {},
): Promise<{ lockfileSha256: string }> {
  const decision = inspectDependencies(stagingDir, options.registry);
  if (!decision.needsInstall || !decision.lockfileSha256) {
    return { lockfileSha256: '' };
  }
  const registry = normalizeRegistry(options.registry);
  const workRoot = options.tmpRoot || stagingDir;
  const workDir = path.join(stagingDir, '.npm-work');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  const tmpDir = path.join(workDir, 'tmp');
  fs.mkdirSync(tmpDir, { mode: 0o700 });
  const env = buildNpmEnv(workDir, registry);
  const spawnFn = (options.spawnImpl || realSpawn) as SpawnImpl;
  const args = [
    npmCliPath(),
    'ci',
    '--omit=dev',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--registry',
    registry.href,
  ];
  const result = await runSpawn(
    spawnFn,
    args,
    stagingDir,
    env,
    options.timeoutMs ?? NPM_INSTALL_TIMEOUT_MS,
  );
  fs.rmSync(workDir, { recursive: true, force: true });
  if (!result.ok) {
    throw pluginError('dependency_install_failed', { message: '依赖安装失败' });
  }
  assertVersionTreeLimits(stagingDir);
  void workRoot;
  return { lockfileSha256: decision.lockfileSha256 };
}

function runSpawn(
  spawnFn: SpawnImpl,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    let child: SpawnedChild;
    try {
      child = spawnFn(process.execPath, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      }) as unknown as SpawnedChild;
    } catch {
      resolve({ ok: false });
      return;
    }
    let outputBytes = 0;
    const onData = (chunk: unknown) => {
      outputBytes += Buffer.isBuffer(chunk) ? chunk.length : 0;
      if (outputBytes > 64 * 1024) {
        outputBytes = 0;
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok });
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(false);
    }, timeoutMs);
    timer.unref?.();
    child.on('error', () => finish(false));
    child.on('close', (code: unknown) => finish(code === 0));
  });
}

function symlinkInside(root: string, target: string): boolean {
  try {
    const real = fs.realpathSync(target);
    const realRoot = fs.realpathSync(root);
    return real === realRoot || real.startsWith(`${realRoot}${path.sep}`);
  } catch {
    return false;
  }
}

export function assertVersionTreeLimits(versionDir: string): void {
  const stats = treeStats(versionDir);
  if (stats.bytes > VERSION_MAX_BYTES || stats.files > VERSION_MAX_FILES) {
    throw pluginError('dependency_install_failed', { message: '插件版本目录超过体积或文件数上限' });
  }
  const stack = [versionDir];
  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        if (!symlinkInside(versionDir, full)) {
          throw pluginError('dependency_install_failed', {
            message: 'node_modules 包含越界符号链接',
          });
        }
        continue;
      }
      if (stat.isDirectory()) stack.push(full);
    }
  }
}

export function sha256Buffer(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export { normalizeRegistry } from './package-types.js';
