/*
 * DEP-P1 ITEM 8：统一 tar 封装回归。
 * 静态断言备份/离线包/插件包共用 src/shared/tar-ustar.ts + tar 库 Header/Parser；
 * 字节兼容、嵌套 prefix、离线包确定性、流式大条目/中止清理、恶意矩阵、
 * 插件目录计数与 PAX 全局头边界、加密备份→解密 CLI→恢复与恶意包无残留。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  createTarGz,
  readTarGzEntries,
  readTarGzStream,
  tarHeaderFor,
  TarArchiveError,
} from '../src/modules/backup/tar.js';
import { encryptFile } from '../src/modules/backup/encryption.js';
import { runLocalBackup } from '../src/modules/backup/pipeline.js';
import {
  buildTarHeader,
  createOfflinePackageStream,
  prepareOfflinePackage,
} from '../src/modules/monitor-hosts/offline-package.js';
import { detectArchiveKind, extractTarBytes } from '../src/modules/plugin-host/archive-tar.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';

const BLOCK = 512;
const BUNDLE_NAMES = ['manifest.json', 'SHA256SUMS', 'secret.key', 'subdeck.db'];
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const DECRYPT_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'backup-decrypt.js');
const RESTORE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-restore.js');
const APP_VERSION = (
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }
).version;
const PASS = 'unified-tar-passphrase-123';

interface RawEntry {
  name?: string;
  nameBytes?: Buffer;
  prefix?: string;
  typeflag?: string;
  data?: Buffer;
  sizeOverride?: number;
  sizeField?: string;
  modeField?: string | Buffer;
  uidField?: string | Buffer;
  gidField?: string | Buffer;
  mtimeField?: string | Buffer;
  checksum?: 'bad';
  omitBody?: boolean;
}

function octalField(value: number, length: number): Buffer {
  return Buffer.from(`${value.toString(8).padStart(length - 1, '0')}\0`, 'ascii');
}

function writeRawField(
  block: Buffer,
  override: string | Buffer | undefined,
  offset: number,
  length: number,
  fallback: Buffer,
): void {
  block.fill(0, offset, offset + length);
  if (override === undefined) {
    fallback.copy(block, offset);
    return;
  }
  const bytes = Buffer.isBuffer(override) ? override : Buffer.from(override, 'ascii');
  bytes.copy(block, offset, 0, Math.min(bytes.length, length));
}

function rawHeader(entry: RawEntry): Buffer {
  const block = Buffer.alloc(BLOCK);
  const nameBytes = entry.nameBytes ?? Buffer.from(entry.name ?? 'file.txt', 'utf8');
  nameBytes.copy(block, 0, 0, Math.min(nameBytes.length, 100));
  writeRawField(block, entry.modeField, 100, 8, octalField(0o600, 8));
  writeRawField(block, entry.uidField, 108, 8, octalField(0, 8));
  writeRawField(block, entry.gidField, 116, 8, octalField(0, 8));
  if (entry.sizeField !== undefined) {
    writeRawField(block, entry.sizeField, 124, 12, Buffer.alloc(0));
  } else {
    octalField(entry.sizeOverride ?? entry.data?.length ?? 0, 12).copy(block, 124);
  }
  writeRawField(block, entry.mtimeField, 136, 12, octalField(1_700_000_000, 12));
  block.fill(0x20, 148, 156);
  block.write(entry.typeflag ?? '0', 156, 1, 'ascii');
  if (entry.prefix) {
    Buffer.from(entry.prefix, 'utf8').copy(block, 345, 0, Math.min(155, entry.prefix.length));
  }
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  const checksum = sum + (entry.checksum === 'bad' ? 1 : 0);
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return block;
}

function rawTar(
  entries: RawEntry[],
  { endBlocks = 2, trailer }: { endBlocks?: number; trailer?: Buffer } = {},
): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(rawHeader(entry));
    const data = entry.data ?? Buffer.alloc(0);
    if (!entry.omitBody) {
      parts.push(data);
      const declared = entry.sizeOverride ?? data.length;
      const padding = (BLOCK - (declared % BLOCK)) % BLOCK;
      if (padding) parts.push(Buffer.alloc(padding));
    }
  }
  for (let index = 0; index < endBlocks; index += 1) parts.push(Buffer.alloc(BLOCK));
  if (trailer) parts.push(trailer);
  return Buffer.concat(parts);
}

interface ParsedRawEntry {
  name: string;
  size: number;
  mode: number;
  uid: number;
  gid: number;
  mtime: number;
  typeflag: string;
  magic: string;
  version: string;
  data: Buffer;
  header: Buffer;
}

function checksumOf(block: Buffer): number {
  let sum = 0;
  for (const [index, byte] of block.entries()) sum += index >= 148 && index < 156 ? 0x20 : byte;
  return sum;
}

function rawOctalText(block: Buffer, offset: number, length: number): number {
  const text = block
    .subarray(offset, offset + length)
    .toString('ascii')
    .replace(/\0.*$/, '')
    .trim();
  return text ? Number.parseInt(text, 8) : 0;
}

function parseRawEntries(buffer: Buffer): ParsedRawEntry[] {
  const entries: ParsedRawEntry[] = [];
  let offset = 0;
  while (offset + BLOCK <= buffer.length) {
    const block = buffer.subarray(offset, offset + BLOCK);
    if (block.every((byte) => byte === 0)) break;
    assert.equal(checksumOf(block), rawOctalText(block, 148, 8), 'raw checksum');
    const rawName = block.subarray(0, 100).toString('utf8').split('\0')[0];
    const rawPrefix = block.subarray(345, 500).toString('utf8').split('\0')[0];
    const size = rawOctalText(block, 124, 12);
    const data = buffer.subarray(offset + BLOCK, offset + BLOCK + size);
    entries.push({
      name: rawPrefix ? `${rawPrefix}/${rawName}` : rawName,
      size,
      mode: rawOctalText(block, 100, 8),
      uid: rawOctalText(block, 108, 8),
      gid: rawOctalText(block, 116, 8),
      mtime: rawOctalText(block, 136, 12),
      typeflag: block.subarray(156, 157).toString('ascii'),
      magic: block.subarray(257, 263).toString('ascii'),
      version: block.subarray(263, 265).toString('ascii'),
      data,
      header: block,
    });
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}

function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeTemp(t: { after(fn: () => unknown): unknown }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readSource(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

async function collectStream(stream: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(parts);
}

async function assertBackupReject(
  raw: Buffer,
  options: Parameters<typeof readTarGzEntries>[1],
  pattern: RegExp,
  label: string,
): Promise<void> {
  await assert.rejects(
    () => readTarGzEntries(Readable.from([raw]), options),
    (err: unknown) =>
      err instanceof TarArchiveError && pattern.test(String((err as Error).message)),
    label,
  );
}

function paxRecord(key: string, value: string): Buffer {
  const tail = ` ${key}=${value}\n`;
  const tailLength = Buffer.byteLength(tail, 'utf8');
  let length = tailLength + 1;
  while (String(length).length + tailLength !== length) length = tailLength + String(length).length;
  return Buffer.from(`${length}${tail}`, 'utf8');
}

function paxEntry(data: Buffer): RawEntry {
  return { name: 'pax_global_header', typeflag: 'g', data };
}

async function assertPluginInvalid(
  bytes: Buffer,
  root: string,
  label: string,
  pattern?: RegExp,
): Promise<void> {
  const dest = fs.mkdtempSync(path.join(root, 'p-'));
  fs.chmodSync(dest, 0o700);
  await assert.rejects(
    () => extractTarBytes(bytes, dest),
    (err: unknown) => {
      const extra = (err as { extra?: { code?: string } }).extra;
      assert.equal(extra?.code, 'invalid_package', `${label}: ${String((err as Error).message)}`);
      if (pattern) assert.match(String((err as Error).message), pattern, label);
      return true;
    },
    label,
  );
}

function trackedIterable(chunks: Buffer[]) {
  const state = { returned: false };
  const iterable: AsyncIterable<Buffer> = {
    async *[Symbol.asyncIterator]() {
      try {
        for (const chunk of chunks) yield chunk;
      } finally {
        state.returned = true;
      }
    },
  };
  return { iterable, state };
}

function runCli(
  cli: string,
  args: string[],
  env: Record<string, string | undefined> = {},
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
}

test('静态：三处 tar 实现共用 shared/tar-ustar 与 tar 库，无重复头写入/扫描器与 A→B 导入', () => {
  const backup = readSource('src/modules/backup/tar.ts');
  const offline = readSource('src/modules/monitor-hosts/offline-package.ts');
  const pluginTar = readSource('src/modules/plugin-host/archive-tar.ts');
  const pluginZip = readSource('src/modules/plugin-host/archive-zip.ts');
  const shared = readSource('src/shared/tar-ustar.ts');
  for (const [label, source] of [
    ['backup', backup],
    ['offline', offline],
    ['plugin', pluginTar],
  ] as Array<[string, string]>) {
    assert.match(source, /shared\/tar-ustar\.js/, label);
    assert.doesNotMatch(source, /['"]ustar\\0['"]/, `${label} 不得自写 ustar magic`);
  }
  assert.match(shared, /from 'tar'/);
  assert.match(shared, /new Header\(/);
  assert.match(pluginTar, /from 'tar'/);
  assert.match(pluginTar, /new Parser\(/);
  for (const name of [
    'isZeroBlock',
    'parseTarRawOctal',
    'validateTarRawHeaderName',
    'validatePaxGlobalRecords',
  ]) {
    assert.match(shared, new RegExp(`export function ${name}`), name);
    assert.doesNotMatch(pluginZip, new RegExp(`function ${name}`), name);
  }
  assert.doesNotMatch(
    backup,
    /function (parseOctalField|verifyChecksum|header)\(|class ChunkReader/,
  );
  assert.doesNotMatch(offline, /function writeOctal\(/);
  assert.doesNotMatch(pluginTar, /function (decodeTarHeader|createTarScanner)\(/);
  assert.doesNotMatch(backup, /modules\/(monitor-hosts|plugin-host)/);
  assert.doesNotMatch(offline, /modules\/(backup|plugin-host)/);
  assert.doesNotMatch(pluginTar, /modules\/(backup|monitor-hosts)/);
  assert.doesNotMatch(shared, /node:|from '\./);
  const decrypt = readSource('scripts/backup-decrypt.ts');
  assert.match(decrypt, /插件备份白名单条目/);
  assert.match(decrypt, /maxEntries 200000/);
});

test('备份头与旧 ustar 四件格式逐字节一致，旧解析逻辑可读且尾部零块正确', async () => {
  const inputs = [
    { name: 'manifest.json', data: Buffer.from('{"schema":"subdeck.backup"}') },
    { name: 'SHA256SUMS', data: Buffer.from(`${'a'.repeat(64)}  manifest.json\n`) },
    { name: 'secret.key', data: crypto.randomBytes(32) },
    { name: 'subdeck.db', data: crypto.randomBytes(4096) },
  ];
  const archive = createTarGz(inputs, { mtime: 1_700_000_000 });
  const raw = gunzipSync(archive);
  const expected = rawTar(inputs.map((item) => ({ name: item.name, data: item.data })));
  assert.equal(raw.equals(expected), true, 'createTarGz 字节必须与旧 ustar 一致');
  const parsed = parseRawEntries(raw);
  assert.deepEqual(
    parsed.map((entry) => entry.name),
    inputs.map((item) => item.name),
  );
  for (const [index, entry] of parsed.entries()) {
    assert.equal(entry.mode, 0o600);
    assert.equal(entry.uid, 0);
    assert.equal(entry.gid, 0);
    assert.equal(entry.mtime, 1_700_000_000);
    assert.equal(entry.typeflag, '0');
    assert.equal(entry.magic, 'ustar\0');
    assert.equal(entry.version, '00');
    assert.equal(entry.header.subarray(100, 108).toString('ascii'), '0000600\0');
    assert.equal(entry.data.equals(inputs[index].data), true);
  }
  assert.equal(
    raw.subarray(raw.length - 1024).every((byte) => byte === 0),
    true,
  );
  const entries = await readTarGzEntries(Readable.from([raw]), { allowedNames: BUNDLE_NAMES });
  for (const item of inputs) assert.equal(entries.get(item.name)?.equals(item.data), true);
});

test('嵌套条目 ustar prefix：255 字节可写可读、256 字节拒绝，旧解析逻辑兼容', async () => {
  const boundary = `${'a'.repeat(150)}/bcd/${'c'.repeat(100)}`;
  assert.equal(Buffer.byteLength(boundary, 'utf8'), 255);
  const data = Buffer.from('nested-data');
  const archive = createTarGz([{ name: boundary, data }], {
    allowNested: true,
    mtime: 1_700_000_000,
  });
  const raw = gunzipSync(archive);
  const parsed = parseRawEntries(raw);
  assert.equal(parsed[0].name, boundary);
  assert.equal(parsed[0].data.equals(data), true);
  assert.equal(
    parsed[0].header.subarray(345, 500).some((byte) => byte !== 0),
    true,
  );
  const header = tarHeaderFor(boundary, data.length, 0o600, 1_700_000_000, true);
  assert.equal(header.equals(parsed[0].header), true);
  const entries = await readTarGzEntries(Readable.from([raw]), { allowNested: true });
  assert.equal(entries.get(boundary)?.equals(data), true);
  await assert.rejects(() => readTarGzEntries(Readable.from([raw])), /前缀扩展/);
  const tooLong = `${'a'.repeat(150)}/bcd/${'c'.repeat(101)}`;
  assert.equal(Buffer.byteLength(tooLong, 'utf8'), 256);
  assert.throws(
    () => createTarGz([{ name: tooLong, data: 'x' }], { allowNested: true }),
    /文件名过长/,
  );
});

test('备份流式：大条目分块 ≤64KiB、跨块往返与回调中止归还数据源', async () => {
  const big = crypto.randomBytes(200_000);
  const raw = rawTar([{ name: 'subdeck.db', data: big }]);
  const chunks = Array.from({ length: Math.ceil(raw.length / 300) }, (_, index) =>
    raw.subarray(index * 300, (index + 1) * 300),
  );
  const sizes: number[] = [];
  const parts: Buffer[] = [];
  await readTarGzStream(Readable.from(chunks), {
    allowedNames: ['subdeck.db'],
    async onEntry({ name, chunks: body }) {
      assert.equal(name, 'subdeck.db');
      for await (const chunk of body) {
        sizes.push(chunk.length);
        parts.push(chunk);
      }
    },
  });
  assert.ok(sizes.length > 1);
  assert.equal(
    sizes.every((size) => size <= 64 * 1024),
    true,
  );
  assert.equal(Buffer.concat(parts).equals(big), true);
  const tracked = trackedIterable(chunks);
  const boom = new Error('callback-abort');
  await assert.rejects(
    () =>
      readTarGzStream(tracked.iterable, {
        async onEntry({ chunks: body }) {
          const iterator = body[Symbol.asyncIterator]();
          await iterator.next();
          throw boom;
        },
      }),
    (err: unknown) => err === boom,
  );
  assert.equal(tracked.state.returned, true, '回调抛错后必须归还数据源');
});

test('备份拒绝矩阵：非普通类型/PAX/GNU/链接/路径/前缀/重复', async () => {
  for (const typeflag of ['1', '2', '3', '4', '5', '6', '7', 'x', 'g', 'L', 'K', 'Z', 'A']) {
    await assertBackupReject(
      rawTar([{ name: 'f.txt', typeflag }]),
      {},
      /普通文件/,
      `typeflag ${typeflag}`,
    );
  }
  const pathCases: Array<[RawEntry, RegExp, string]> = [
    [{ name: '/etc/passwd' }, /路径非法/, 'absolute'],
    [{ name: '../x' }, /路径非法/, 'dotdot'],
    [{ name: 'a/../b' }, /路径非法/, 'nested-dotdot'],
    [{ name: './x' }, /路径非法/, 'dot'],
    [{ name: 'a/b' }, /单层文件/, 'nested-default'],
    [{ name: '' }, /条目名为空/, 'empty'],
    [{ name: 'a\\b' }, /条目名非法/, 'backslash'],
    [
      { nameBytes: Buffer.concat([Buffer.from('a.txt'), Buffer.from([0]), Buffer.from('x')]) },
      /条目名非法/,
      'nul-tail',
    ],
    [{ name: 'bad\nname' }, /条目名非法/, 'control'],
    [{ prefix: 'dir', name: 'file' }, /前缀扩展/, 'prefix'],
  ];
  for (const [entry, pattern, label] of pathCases) {
    await assertBackupReject(rawTar([entry]), {}, pattern, label);
  }
  const duplicate = rawTar([
    { name: 'a.txt', data: Buffer.from('1') },
    { name: 'a.txt', data: Buffer.from('2') },
  ]);
  await assertBackupReject(duplicate, {}, /重复条目/, 'duplicate');
});

test('备份拒绝矩阵：数值字段/溢出/缺 NUL/尾部污染/坏校验和', async () => {
  const cases: Array<[RawEntry, RegExp, string]> = [
    [{ modeField: '9999999\0' }, /头字段非法/, 'mode-invalid'],
    [{ modeField: '77777777' }, /头字段非法/, 'mode-missing-nul'],
    [
      { modeField: Buffer.from([0x30, 0x30, 0x36, 0x30, 0x30, 0x00, 0x78, 0x00]) },
      /头字段非法/,
      'mode-tail-pollution',
    ],
    [{ modeField: octalField(0o10000, 8) }, /头字段非法/, 'mode-overflow'],
    [{ uidField: '9999999\0' }, /头字段非法/, 'uid-invalid'],
    [{ gidField: '00000007' }, /头字段非法/, 'gid-missing-nul'],
    [{ mtimeField: '777777777777' }, /头字段非法/, 'mtime-overflow'],
    [{ sizeField: '9abc' }, /头字段非法/, 'size-invalid'],
    [{ sizeField: '777777777777' }, /头字段非法/, 'size-overflow'],
    [{ checksum: 'bad' }, /校验和失败/, 'checksum'],
  ];
  for (const [entry, pattern, label] of cases) {
    await assertBackupReject(
      rawTar([{ name: 'f.txt', data: Buffer.from('x'), ...entry }]),
      {},
      pattern,
      label,
    );
  }
});

test('备份拒绝矩阵：空包/结束标记/截断/尾随数据/尾随超限/白名单', async () => {
  await assertBackupReject(Buffer.alloc(0), {}, /归档为空/, 'empty-stream');
  await assertBackupReject(rawTar([]), {}, /归档为空/, 'zero-blocks');
  await assertBackupReject(
    rawTar([{ name: 'f.txt', data: Buffer.from('x') }], { endBlocks: 0 }),
    {},
    /缺少结束标记/,
    'no-end',
  );
  const valid = rawTar([{ name: 'f.txt', data: Buffer.from('hello') }]);
  await assertBackupReject(valid.subarray(0, 100), {}, /归档被截断/, 'truncated-header');
  await assertBackupReject(valid.subarray(0, BLOCK + 2), {}, /归档条目被截断/, 'truncated-body');
  await assertBackupReject(
    Buffer.concat([rawHeader({ name: 'f.txt', sizeOverride: 10 }), Buffer.from('abc')]),
    {},
    /归档条目被截断/,
    'short-declared-body',
  );
  await assertBackupReject(
    rawTar([{ name: 'f.txt', data: Buffer.from('x') }], { trailer: Buffer.alloc(BLOCK, 1) }),
    {},
    /结束后仍有数据/,
    'trailing-nonzero',
  );
  await assertBackupReject(
    rawTar([{ name: 'f.txt', data: Buffer.from('x') }], { trailer: Buffer.alloc(20480) }),
    {},
    /尾部填充超限/,
    'trailing-over',
  );
  await assertBackupReject(
    rawTar([{ name: 'a.txt', data: Buffer.from('1') }]),
    { allowedNames: BUNDLE_NAMES },
    /不允许的条目/,
    'whitelist',
  );
  const atLimit = rawTar([{ name: 'f.txt', data: Buffer.from('x') }], {
    trailer: Buffer.alloc(9216),
  });
  const ok = await readTarGzEntries(Readable.from([atLimit]));
  assert.equal(ok.get('f.txt')?.toString(), 'x');
});

test('备份资源上限：条目数量/声明总大小/真实解压流/单条目过大', async () => {
  await assertBackupReject(
    rawTar([
      { name: 'a.txt', data: Buffer.from('1') },
      { name: 'b.txt', data: Buffer.from('2') },
    ]),
    { maxEntries: 1 },
    /条目数量超限/,
    'entry-count',
  );
  await assert.rejects(
    () =>
      readTarGzStream(Readable.from([rawTar([{ name: 'a.txt', data: Buffer.alloc(100) }])]), {
        maxTotalBytes: 10,
        async onEntry() {},
      }),
    /归档解压体积超限/,
  );
  await assert.rejects(
    () => readTarGzEntries(Readable.from([Buffer.alloc(200_000, 0x61)]), { maxEntryBytes: 1024 }),
    /归档解压体积超限/,
  );
  await assert.rejects(
    () =>
      readTarGzEntries(Readable.from([rawTar([{ name: 'a.txt', data: Buffer.alloc(2000) }])]), {
        maxEntryBytes: 1024,
      }),
    /归档条目过大/,
  );
});

async function createOfflineFixture(t: { after(fn: () => unknown): unknown }) {
  const dir = makeTemp(t, 'subdeck-tar-unified-offline-');
  const amd64 = crypto.randomBytes(200_000);
  const arm64 = crypto.randomBytes(8_192);
  const amdPath = path.join(dir, 'amd64.bin');
  const armPath = path.join(dir, 'arm64.bin');
  fs.writeFileSync(amdPath, amd64, { mode: 0o755 });
  fs.writeFileSync(armPath, arm64, { mode: 0o755 });
  const installScript = '#!/bin/sh\n# SUBDECK_AGENT_OFFLINE_PACKAGE=1\n# install-sentinel\n';
  const build = () =>
    prepareOfflinePackage({
      installScript,
      binaryPaths: { 'linux-amd64': amdPath, 'linux-arm64': armPath },
    });
  const first = await collectStream(createOfflinePackageStream(await build()));
  const second = await collectStream(createOfflinePackageStream(await build()));
  return { dir, amd64, arm64, installScript, first, second };
}

function legacyOfflineRaw(parsed: ParsedRawEntry[], amd64: Buffer, arm64: Buffer): Buffer {
  const zeroTime = octalField(0, 12);
  const entry = (name: string, data: Buffer, mode: number): RawEntry => ({
    name,
    data,
    modeField: octalField(mode, 8),
    mtimeField: zeroTime,
  });
  return rawTar([
    entry('install.sh', parsed[0].data, 0o755),
    entry('linux-amd64', amd64, 0o755),
    entry('linux-arm64', arm64, 0o755),
    entry('SHA256SUMS', parsed[3].data, 0o644),
  ]);
}

test('离线包：4 条目确定性/权限/固定时间/哈希，旧解析逻辑可读', async (t) => {
  const { amd64, arm64, installScript, first, second } = await createOfflineFixture(t);
  assert.equal(first.equals(second), true, '同输入离线包必须逐字节确定');
  const parsed = parseRawEntries(gunzipSync(first));
  assert.deepEqual(
    parsed.map((entry) => entry.name),
    ['install.sh', 'linux-amd64', 'linux-arm64', 'SHA256SUMS'],
  );
  assert.deepEqual(
    parsed.map((entry) => entry.mode),
    [0o755, 0o755, 0o755, 0o644],
  );
  for (const entry of parsed) {
    assert.equal(entry.uid, 0);
    assert.equal(entry.gid, 0);
    assert.equal(entry.mtime, 0);
    assert.equal(entry.typeflag, '0');
    assert.equal(entry.magic, 'ustar\0');
    assert.equal(entry.version, '00');
  }
  assert.equal(parsed[0].data.toString('utf8'), installScript);
  assert.equal(parsed[1].data.equals(amd64), true);
  assert.equal(parsed[2].data.equals(arm64), true);
  const sums = [
    `${sha256Hex(parsed[0].data)}  install.sh`,
    `${sha256Hex(amd64)}  linux-amd64`,
    `${sha256Hex(arm64)}  linux-arm64`,
  ].join('\n');
  assert.equal(parsed[3].data.toString('utf8'), `${sums}\n`);
});

test('离线包：与旧 ustar 头逐字节一致，导出 buildTarHeader 不发散且不留含 token 临文件', async (t) => {
  const { dir, amd64, arm64, first } = await createOfflineFixture(t);
  const raw = gunzipSync(first);
  const parsed = parseRawEntries(raw);
  const expectedRaw = legacyOfflineRaw(parsed, amd64, arm64);
  assert.equal(raw.equals(expectedRaw), true, '离线包头与旧实现逐字节一致');
  const header = buildTarHeader({ name: 'install.sh', size: parsed[0].data.length, mode: 0o755 });
  assert.equal(header.equals(expectedRaw.subarray(0, BLOCK)), true);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['amd64.bin', 'arm64.bin']);
  assert.equal(
    fs
      .readdirSync(dir)
      .some((name) => fs.readFileSync(path.join(dir, name)).includes('install-sentinel')),
    false,
  );
});

test('插件 tar 提取：普通文件/目录/gzip 往返、权限与 PAX 全局头安全跳过', async (t) => {
  const root = makeTemp(t, 'subdeck-tar-unified-plugin-');
  const json = Buffer.from('{"id":"zz-unified"}');
  const indexJs = Buffer.from('export const x = 1;\n');
  const files: RawEntry[] = [
    { name: 'plugin.json', data: json },
    { name: 'subdir', typeflag: '5' },
    { name: 'subdir/index.js', data: indexJs },
  ];
  for (const [kind, bytes] of [
    ['tar', rawTar(files)],
    ['tar.gz', gzipSync(rawTar(files))],
  ] as Array<[string, Buffer]>) {
    const dest = fs.mkdtempSync(path.join(root, `${kind}-`));
    const result = await extractTarBytes(bytes, dest, { gzip: kind === 'tar.gz' });
    assert.equal(result.files, 2, kind);
    assert.equal(result.bytes, json.length + indexJs.length, kind);
    assert.equal(fs.readFileSync(path.join(dest, 'plugin.json'), 'utf8'), '{"id":"zz-unified"}');
    assert.equal(
      fs.readFileSync(path.join(dest, 'subdir', 'index.js'), 'utf8'),
      'export const x = 1;\n',
    );
    assert.equal(fs.statSync(path.join(dest, 'plugin.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dest, 'subdir')).mode & 0o777, 0o700);
  }
  const paxDest = fs.mkdtempSync(path.join(root, 'pax-'));
  const paxArchive = rawTar([
    { name: 'pax_global_header', typeflag: 'g', data: paxRecord('comment', 'a'.repeat(40)) },
    ...files,
  ]);
  const paxResult = await extractTarBytes(gzipSync(paxArchive), paxDest);
  assert.equal(paxResult.files, 2);
  assert.equal(fs.existsSync(path.join(paxDest, 'plugin.json')), true);
  assert.equal(detectArchiveKind('a.zip'), 'zip');
  assert.equal(detectArchiveKind('a.tar'), 'tar');
  assert.equal(detectArchiveKind('a.tgz'), 'tar.gz');
  assert.throws(() => detectArchiveKind('a.rar'), /仅支持 zip/);
});

test('插件拒绝矩阵：PAX 全局头数量/大小/键/控制字符/格式非法', async (t) => {
  const root = makeTemp(t, 'subdeck-tar-unified-paxbad-');
  const goodPax = paxEntry(paxRecord('comment', 'ok'));
  const regular = { name: 'plugin.json', data: Buffer.from('{}') };
  const cases: Array<[string, Buffer, RegExp]> = [
    ['count', rawTar([goodPax, goodPax, goodPax, goodPax, goodPax, regular]), /数量超限/],
    ['bytes', rawTar([paxEntry(Buffer.alloc(16 * 1024 + 1, 0x61)), regular]), /PAX 全局头超限/],
    ['key-path', rawTar([paxEntry(paxRecord('path', '../x')), regular]), /字段不被允许/],
    ['key-link', rawTar([paxEntry(paxRecord('linkpath', '/etc/passwd')), regular]), /字段不被允许/],
    ['control', rawTar([paxEntry(paxRecord('comment', 'a\tb')), regular]), /控制字符/],
    ['nul', rawTar([paxEntry(paxRecord('comment', 'a\0b')), regular]), /非法字符/],
    ['length', rawTar([paxEntry(Buffer.from('99 comment=abc\n')), regular]), /长度非法/],
    [
      'leading-zero',
      rawTar([paxEntry(Buffer.from(`052 comment=${'a'.repeat(40)}\n`)), regular]),
      /长度非法/,
    ],
    [
      'truncated',
      rawTar([paxEntry(Buffer.from('10 comment=abc\n')), regular]),
      /缺少换行|长度非法/,
    ],
    ['format', rawTar([paxEntry(Buffer.from(' noequals\n')), regular]), /格式非法|长度非法/],
  ];
  for (const [label, archive, pattern] of cases) {
    await assertPluginInvalid(archive, root, label, pattern);
  }
});

test('插件拒绝矩阵：PAX 扩展/GNU/链接/设备/FIFO/未知类型与路径穿越/重复/冲突', async (t) => {
  const root = makeTemp(t, 'subdeck-tar-unified-typebad-');
  const regular = { name: 'plugin.json', data: Buffer.from('{}') };
  for (const [label, entry, pattern] of [
    ['pax-x', { name: 'PaxHeader', typeflag: 'x', data: paxRecord('comment', 'x') }, /PAX 扩展头/],
    ['gnu-L', { name: 'longpath', typeflag: 'L', data: Buffer.from('x') }, /GNU 扩展头/],
    ['gnu-K', { name: 'longlink', typeflag: 'K', data: Buffer.from('x') }, /GNU 扩展头/],
    ['symlink', { name: 'link', typeflag: '2' }, /符号链接或硬链接/],
    ['hardlink', { name: 'link', typeflag: '1' }, /符号链接或硬链接/],
    ['chardev', { name: 'dev', typeflag: '3' }, /不支持的文件类型/],
    ['blockdev', { name: 'dev', typeflag: '4' }, /不支持的文件类型/],
    ['fifo', { name: 'fifo', typeflag: '6' }, /不支持的文件类型/],
    ['contiguous', { name: 'f', typeflag: '7' }, /不支持的文件类型/],
    ['solaris', { name: 'f', typeflag: 'A' }, /不支持的文件类型/],
  ] as Array<[string, RawEntry, RegExp]>) {
    await assertPluginInvalid(rawTar([entry]), root, label, pattern);
  }
  const pathCases: Array<[string, RawEntry, RegExp]> = [
    ['traversal', { name: '../escape', data: Buffer.from('x') }, /路径非法/],
    ['absolute', { name: '/etc/passwd', data: Buffer.from('x') }, /路径非法/],
    ['backslash', { name: 'a\\b', data: Buffer.from('x') }, /路径非法/],
    ['dotdot', { name: 'a/../b', data: Buffer.from('x') }, /路径非法/],
    ['dot', { name: './x', data: Buffer.from('x') }, /路径非法/],
    ['empty-segment', { name: 'a//b', data: Buffer.from('x') }, /路径非法/],
    ['control', { name: 'bad\nname', data: Buffer.from('x') }, /路径非法/],
    [
      'nul-tail',
      {
        nameBytes: Buffer.concat([Buffer.from('a'), Buffer.from([0]), Buffer.from('b')]),
        data: Buffer.from('x'),
      },
      /条目名非法/,
    ],
  ];
  for (const [label, entry, pattern] of pathCases) {
    await assertPluginInvalid(rawTar([regular, entry]), root, label, pattern);
  }
  await assertPluginInvalid(
    rawTar([regular, { ...regular, data: Buffer.from('{"id":"dup"}') }]),
    root,
    'duplicate',
    /重复路径/,
  );
  await assertPluginInvalid(
    rawTar([
      { name: 'a', data: Buffer.from('file') },
      { name: 'a/b', data: Buffer.from('nested') },
    ]),
    root,
    'conflict',
    /路径冲突/,
  );
});

test('插件目录计数、尾随零块上限与 gzip 错误边界', async (t) => {
  const root = makeTemp(t, 'subdeck-tar-unified-plugin-limits-');
  const regular = { name: 'plugin.json', data: Buffer.from('{}') };
  const dirs = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ name: `d${index}`, typeflag: '5' }));
  const boundary = rawTar([regular, ...dirs(1999)]);
  const okDest = fs.mkdtempSync(path.join(root, 'boundary-'));
  const result = await extractTarBytes(boundary, okDest);
  assert.equal(result.files, 1);
  await assertPluginInvalid(rawTar([regular, ...dirs(2000)]), root, 'dir-bomb', /数量超限/);
  const trailingOk = rawTar([regular], { trailer: Buffer.alloc(9216) });
  const okTrailingDest = fs.mkdtempSync(path.join(root, 'trail-ok-'));
  await extractTarBytes(trailingOk, okTrailingDest);
  // GitHub codeload（git archive）形状：结束标记跨 10240 记录边界时，
  // 写入器补齐当前记录再补一段新记录，尾部零填充实测 10752 字节，必须接受。
  // 回归：插件从 GitHub 安装曾在此报「归档尾部填充超限」。
  const githubTail = rawTar([regular], { trailer: Buffer.alloc(9728) });
  const githubDest = fs.mkdtempSync(path.join(root, 'trail-github-'));
  await extractTarBytes(githubTail, githubDest);
  await assertPluginInvalid(
    rawTar([regular], { trailer: Buffer.alloc(20480) }),
    root,
    'trail-over',
    /尾部填充超限/,
  );
  await assertPluginInvalid(
    rawTar([{ name: 'dir', typeflag: '5', data: Buffer.from('x') }]),
    root,
    'dir-size',
    /目录条目大小非法/,
  );
  await assertPluginInvalid(rawTar([], { endBlocks: 0 }), root, 'no-end', /缺少结束标记|归档为空/);
  await assertPluginInvalid(
    Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00]),
    root,
    'bad-gzip',
    /gzip|格式无效/,
  );
  await assertPluginInvalid(
    gzipSync(Buffer.alloc(10)),
    root,
    'empty-gzip',
    /归档被截断|归档为空|缺少结束标记|格式无效/,
  );
});

test('加密备份→解密 CLI→恢复：四件包含有效子目录/权限且无明文残留', async (t) => {
  const root = makeTemp(t, 'subdeck-tar-unified-cli-');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const init = initDb({ dataDir });
  init.db.close();
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const localDir = path.join(root, 'local');
  fs.mkdirSync(localDir, { mode: 0o700 });
  const result = await runLocalBackup({
    dataDir,
    localDir,
    encryptionEnabled: true,
    passphrase: PASS,
    appVersion: APP_VERSION,
    nowMs: Date.now(),
  });
  assert.equal(result.encrypted, true);
  assert.match(result.filename, /\.tar\.gz\.enc$/);
  const pack = path.join(localDir, result.filename);
  const out = path.join(root, 'decrypted');
  const decrypted = runCli(DECRYPT_CLI, [pack, out], { BACKUP_PASSPHRASE: PASS });
  assert.equal(decrypted.status, 0, String(decrypted.stderr));
  for (const name of ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS']) {
    const target = path.join(out, name);
    assert.equal(fs.existsSync(target), true, name);
    assert.equal(fs.statSync(target).mode & 0o777, 0o600, name);
  }
  assert.equal(
    fs
      .readdirSync(out)
      .some((name) => name.startsWith('.subdeck-restore-') || name.endsWith('.partial')),
    false,
  );
  const restoreTarget = path.join(root, 'restored');
  fs.mkdirSync(restoreTarget, { mode: 0o700 });
  const restored = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', restoreTarget]);
  assert.equal(restored.status, 0, String(restored.stderr));
  assert.equal(fs.existsSync(path.join(restoreTarget, 'subdeck.db')), true);
  assert.equal(fs.existsSync(path.join(restoreTarget, 'secret.key')), true);
});

test('加密恶意包：解密 CLI 失败且无输出目录/明文临时残留', async (t) => {
  const root = makeTemp(t, 'subdeck-tar-unified-mal-');
  const tarGz = gzipSync(rawTar([{ name: 'subdeck.db', typeflag: '2' }]));
  const tarPath = path.join(root, 'bad.tar.gz');
  const encPath = path.join(root, 'bad.tar.gz.enc');
  fs.writeFileSync(tarPath, tarGz, { mode: 0o600 });
  await encryptFile({ inputPath: tarPath, outputPath: encPath, passphrase: PASS });
  const out = path.join(root, 'out');
  const result = runCli(DECRYPT_CLI, [encPath, out], { BACKUP_PASSPHRASE: PASS });
  assert.notEqual(result.status, 0);
  assert.match(String(result.stderr), /备份包结构校验失败/);
  assert.equal(fs.existsSync(out), false);
  const leftovers = fs
    .readdirSync(root)
    .filter((name) => name.startsWith('.subdeck-restore-') || name.endsWith('.partial'));
  assert.deepEqual(leftovers, []);
});
