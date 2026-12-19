#!/usr/bin/env node
/*
 * 离线解密/校验 CLI（4.8.0）：把备份包恢复到新建空目录，供 db-restore.js 使用。
 *
 * 安全口径（R10）：
 * - 口令只从环境变量 BACKUP_PASSPHRASE 或 TTY 隐藏输入读取，禁止任何命令行口令参数；
 * - 输出目录必须不存在或只含上次中断留下的本工具临时文件；创建/复用时 0700；
 * - 解密明文先写入同目录 0600 的 `.partial` 临时文件，GCM 认证通过后才原子 rename；
 * - 失败/普通信号退出清理临时明文；SIGKILL/断电残留的临时文件在下次启动时清理；
 * - 只接受固定四个条目与插件备份白名单条目（支持嵌套路径），maxEntries 200000，
 *   拒绝目录/符号链接/绝对路径/`..`/额外条目，并限制解压体积。
 *
 * 用法：
 *   node scripts/backup-decrypt.js <备份包.tar.gz.enc> <新建输出目录>
 *   BACKUP_PASSPHRASE=... node scripts/backup-decrypt.js ...
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { decryptFile, BackupCryptoError } from '../src/modules/backup/encryption.js';
import { readTarGzStream, TarArchiveError } from '../src/modules/backup/tar.js';
import { assertSecretKeyMatchesDatabase } from '../src/platform/crypto.js';
import {
  BUNDLE_ENTRIES,
  PASSPHRASE_ENV,
  RESTORE_TEMP_PREFIX,
} from '../src/modules/backup/constants.js';
import { inspectPassphrase } from '../src/modules/backup/passphrase.js';
import { isPluginBackupEntry } from '../src/modules/backup/plugin-entries.js';

const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const TEXT_ENTRY_LIMIT = 1024 * 1024;
const PARTIAL_SUFFIX = '.partial';
const SIGNAL_CODES: ReadonlyArray<readonly [NodeJS.Signals, number]> = Object.freeze([
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
]);

type TempRegistry = {
  track(file: string): void;
  release(file: string): void;
  cleanup(): void;
};

type RestoreEntries = {
  tempNames: Map<string, string>;
  hashes: Map<string, string>;
};

type TarEntry = {
  name: string;
  size: number;
  chunks: AsyncIterable<Buffer>;
};

type TarStreamOptions = {
  allowedEntry: (name: string) => boolean;
  allowNested: boolean;
  maxTotalBytes: number;
  maxEntries: number;
  onEntry: (entry: TarEntry) => Promise<void>;
};

type BundleManifest = {
  schema?: string;
  integrity?: { integrity?: string };
  secret_key?: { present?: boolean };
  plugins?: { present?: boolean; files?: number; bytes?: number };
};

function fail(message: string): void {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

function errorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err && err.message) {
    return String(err.message);
  }
  return '解密失败';
}

function usage(): void {
  process.stdout.write(
    '用法：node scripts/backup-decrypt.js <备份包.tar.gz.enc> <新建输出目录>\n' +
      `口令只从环境变量 ${PASSPHRASE_ENV} 或终端隐藏输入读取，不接受命令行参数。\n`,
  );
}

function rejectArgvPassphrase(argv: string[]): void {
  if (argv.some((arg) => /^--?pass(phrase|word)\b/i.test(String(arg)))) {
    throw new Error('不接受命令行口令参数；请使用环境变量或终端输入');
  }
}

function readHidden(prompt: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('未配置加密口令，且当前不是终端'));
      return;
    }
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    let value = '';
    const finish = (error: Error | null): void => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off('data', onData);
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish(null);
        if (char === '\u0003') return finish(new Error('已取消'));
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
      return undefined;
    };
    process.stdin.on('data', onData);
  });
}

async function resolvePassphrase(): Promise<string> {
  const inspected = inspectPassphrase(process.env);
  if (inspected.status === 'configured' && typeof inspected.value === 'string')
    return inspected.value;
  if (inspected.status === 'invalid') throw new Error('加密口令不满足要求（12–128 字符）');
  const entered = await readHidden('请输入加密口令：');
  const recheck = inspectPassphrase({ [PASSPHRASE_ENV]: entered });
  if (recheck.status !== 'configured') throw new Error('加密口令不满足要求（12–128 字符）');
  return entered;
}

function parseChecksums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of String(text).split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line.trim());
    if (match) map.set(match[2], match[1]);
  }
  return map;
}

/** 只有本工具生成、且以固定前缀开头的条目才是可清理的临时明文。 */
export function isRestoreTempName(name: string): boolean {
  return String(name).startsWith(RESTORE_TEMP_PREFIX);
}

/**
 * 删除目录内上次中断留下的本工具临时文件（含 `.partial` 明文）；不跟随符号链接，
 * 只删除普通文件，其他条目一律不动。
 */
export function cleanupRestoreTemp(dir: string): string[] {
  const removed: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!isRestoreTempName(name)) continue;
    const target = path.join(dir, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(target);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    fs.rmSync(target, { force: true });
    removed.push(name);
  }
  return removed;
}

function isCleanableTemp(dir: string, name: string): boolean {
  if (!isRestoreTempName(name)) return false;
  try {
    const stat = fs.lstatSync(path.join(dir, name));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * 准备输出目录：不存在则新建 0700；已存在时只接受空目录或仅含本工具临时文件的目录
 * （启动时清理上次崩溃残留），其余一律拒绝且不覆盖。
 */
export function prepareOutputDir(outputDir: string): { adopted: boolean } {
  let stat: fs.Stats | null;
  try {
    stat = fs.lstatSync(outputDir);
  } catch {
    stat = null;
  }
  if (!stat) {
    fs.mkdirSync(outputDir, { recursive: false, mode: 0o700 });
    fs.chmodSync(outputDir, 0o700);
    return { adopted: false };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('输出目录已存在；请使用新建空目录');
  }
  const entries = fs.readdirSync(outputDir);
  if (entries.length > 0) {
    if (!entries.every((name) => isCleanableTemp(outputDir, name))) {
      throw new Error('输出目录已存在；请使用新建空目录');
    }
    cleanupRestoreTemp(outputDir);
  }
  fs.chmodSync(outputDir, 0o700);
  return { adopted: true };
}

/** 待清理临时文件登记：普通失败、信号退出与正常结束时统一删除。 */
export function createTempRegistry(): TempRegistry {
  const files = new Set<string>();
  return {
    track(file: string): void {
      files.add(file);
    },
    release(file: string): void {
      files.delete(file);
    },
    cleanup(): void {
      for (const file of [...files]) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          /* ignore */
        }
        files.delete(file);
      }
    },
  };
}

/** 注册 SIGINT/SIGTERM/SIGHUP：先清理临时明文再退出。返回卸载函数。 */
export function installSignalCleanup(
  registry: TempRegistry,
  {
    target = process,
    exit = (code) => process.exit(code),
  }: { target?: NodeJS.Process; exit?: (code: number) => void } = {},
): () => void {
  const installed = SIGNAL_CODES.map<[NodeJS.Signals, () => void]>(([signal, code]) => {
    const handler = () => {
      registry.cleanup();
      exit(code);
    };
    target.on(signal, handler);
    return [signal, handler];
  });
  return () => {
    for (const [signal, handler] of installed) target.off(signal, handler);
  };
}

async function extractEntries(
  tarGzPath: string,
  outputDir: string,
  registry: TempRegistry,
): Promise<RestoreEntries> {
  const tempNames = new Map<string, string>();
  const hashes = new Map<string, string>();
  const allowed = new Set(BUNDLE_ENTRIES);
  const treeDir = path.join(outputDir, `${RESTORE_TEMP_PREFIX}tree`);
  const gunzip = createGunzip();
  const source = fs.createReadStream(tarGzPath);
  const parseTask = readTarGzStream(gunzip, {
    allowedEntry: (name) => allowed.has(name) || isPluginBackupEntry(name),
    allowNested: true,
    maxTotalBytes: MAX_TOTAL_BYTES,
    maxEntries: 200_000,
    async onEntry({ name, size, chunks }) {
      if ((name === 'manifest.json' || name === 'SHA256SUMS') && size > TEXT_ENTRY_LIMIT) {
        throw new TarArchiveError('清单条目过大');
      }
      const pluginEntry = !allowed.has(name);
      const target = pluginEntry
        ? path.join(treeDir, ...name.split('/'))
        : path.join(outputDir, `${RESTORE_TEMP_PREFIX}${name}`);
      if (pluginEntry) {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.chmodSync(path.dirname(target), 0o700);
      }
      const handle = fs.openSync(target, 'wx', 0o600);
      registry.track(target);
      const hash = crypto.createHash('sha256');
      try {
        for await (const chunk of chunks) {
          hash.update(chunk);
          fs.writeSync(handle, chunk);
        }
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      fs.chmodSync(target, 0o600);
      tempNames.set(name, target);
      hashes.set(name, hash.digest('hex'));
    },
  } as TarStreamOptions);
  const pipeTask = pipeline(source, gunzip);
  try {
    await Promise.all([pipeTask, parseTask]);
  } catch (err) {
    gunzip.destroy();
    source.destroy();
    await Promise.all([pipeTask.catch(() => undefined), parseTask.catch(() => undefined)]);
    throw err;
  }
  return { tempNames, hashes };
}

function requireTempFile(tempNames: Map<string, string>, name: string): string {
  const file = tempNames.get(name);
  if (!file) throw new Error('备份包缺少必要文件');
  return file;
}

function verifyBundle({ tempNames, hashes }: RestoreEntries): BundleManifest {
  for (const required of ['subdeck.db', 'manifest.json', 'SHA256SUMS']) {
    if (!tempNames.has(required)) throw new Error('备份包缺少必要文件');
  }
  const manifest = JSON.parse(fs.readFileSync(requireTempFile(tempNames, 'manifest.json'), 'utf8'));
  if (manifest?.schema !== 'subdeck.backup' || manifest?.integrity?.integrity !== 'ok') {
    throw new Error('备份清单校验失败');
  }
  const checksums = parseChecksums(
    fs.readFileSync(requireTempFile(tempNames, 'SHA256SUMS'), 'utf8'),
  );
  let pluginFiles = 0;
  let pluginBytes = 0;
  for (const [name, expected] of checksums) {
    if (!BUNDLE_ENTRIES.includes(name) && !isPluginBackupEntry(name)) {
      throw new Error('校验清单包含未知条目');
    }
    if (!tempNames.has(name)) throw new Error('校验清单引用了缺失文件');
    if (hashes.get(name) !== expected) throw new Error(`SHA256 校验失败：${name}`);
    if (!BUNDLE_ENTRIES.includes(name)) {
      pluginFiles += 1;
      pluginBytes += fs.statSync(tempNames.get(name) as string).size;
    }
  }
  for (const name of tempNames.keys()) {
    if (!BUNDLE_ENTRIES.includes(name) && !checksums.has(name)) {
      throw new Error('备份包包含未登记校验和的插件条目');
    }
  }
  if (manifest.plugins?.present) {
    if (manifest.plugins.files !== pluginFiles || manifest.plugins.bytes !== pluginBytes) {
      throw new Error('备份插件条目与清单不一致');
    }
  }
  if (manifest.secret_key?.present === true && !tempNames.has('secret.key')) {
    throw new Error('备份包缺少密钥文件');
  }
  return manifest;
}

function verifyDatabase({ tempNames }: { tempNames: Map<string, string> }): void {
  const dbPath = requireTempFile(tempNames, 'subdeck.db');
  const db = new Database(dbPath, { readOnly: true });
  try {
    const integrity = db
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => row.integrity_check)
      .join('; ');
    if (integrity !== 'ok') throw new Error('数据库完整性校验失败');
    const keyPath = tempNames.get('secret.key') || path.join(path.dirname(dbPath), 'missing.key');
    assertSecretKeyMatchesDatabase({ db, keyPath });
  } finally {
    db.close();
  }
}

function publish({
  tempNames,
  outputDir,
  registry,
}: {
  tempNames: Map<string, string>;
  outputDir: string;
  registry: TempRegistry;
}): void {
  for (const [name, temp] of tempNames) {
    const target = path.join(outputDir, ...name.split('/'));
    if (name.includes('/')) {
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.chmodSync(path.dirname(target), 0o700);
    }
    fs.renameSync(temp, target);
    registry.release(temp);
    fs.chmodSync(target, 0o600);
  }
  const treeDir = path.join(outputDir, `${RESTORE_TEMP_PREFIX}tree`);
  if (fs.existsSync(treeDir)) fs.rmSync(treeDir, { recursive: true, force: true });
}

/**
 * 解密到 `.partial` 临时文件，GCM final() 认证通过后才 rename 为可解包归档；
 * 失败/信号退出由 registry 删除临时明文。
 */
async function decryptToArchive({
  inputPath,
  outputDir,
  passphrase,
  registry,
}: {
  inputPath: string;
  outputDir: string;
  passphrase: string;
  registry: TempRegistry;
}): Promise<string> {
  const base = `${RESTORE_TEMP_PREFIX}archive-${crypto.randomBytes(4).toString('hex')}.tar.gz`;
  const partialPath = path.join(outputDir, `${base}${PARTIAL_SUFFIX}`);
  const archivePath = path.join(outputDir, base);
  registry.track(partialPath);
  await decryptFile({ inputPath, outputPath: partialPath, passphrase });
  fs.renameSync(partialPath, archivePath);
  registry.release(partialPath);
  registry.track(archivePath);
  return archivePath;
}

async function main(): Promise<void> {
  const registry = createTempRegistry();
  installSignalCleanup(registry);
  process.on('exit', () => registry.cleanup());
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    usage();
    return;
  }
  const [inputPath, outputDir] = argv;
  if (!inputPath || !outputDir) {
    usage();
    fail('缺少参数');
    return;
  }
  const resolvedInput = path.resolve(inputPath);
  const resolvedOutput = path.resolve(outputDir);
  let expectedOutput = '';
  try {
    rejectArgvPassphrase(argv);
    const passphrase = await resolvePassphrase();
    const stat = fs.lstatSync(resolvedInput);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('备份包必须是普通文件');
    prepareOutputDir(resolvedOutput);
    expectedOutput = resolvedOutput;
    const archivePath = await decryptToArchive({
      inputPath: resolvedInput,
      outputDir: resolvedOutput,
      passphrase,
      registry,
    });
    const { tempNames, hashes } = await extractEntries(archivePath, resolvedOutput, registry);
    verifyBundle({ tempNames, hashes });
    verifyDatabase({ tempNames });
    publish({ tempNames, outputDir: resolvedOutput, registry });
    process.stdout.write('解密与校验完成；请使用 scripts/db-restore.js 恢复。\n');
  } catch (err) {
    if (expectedOutput) {
      try {
        fs.rmSync(expectedOutput, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    if (err instanceof BackupCryptoError) {
      fail(err.code === 'auth' ? '口令错误或备份包已损坏' : `解密失败：${err.message}`);
    } else if (err instanceof TarArchiveError) {
      fail('备份包结构校验失败');
    } else {
      fail(errorMessage(err));
    }
  } finally {
    registry.cleanup();
  }
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainModule()) void main();
