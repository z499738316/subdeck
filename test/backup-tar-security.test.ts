/*
 * W2-2 自研 tar 保留分支的安全边界测试：
 * 既有 ustar+gzip 四件格式往返、写入校验、路径/类型/PAX/GNU/重复/白名单拒绝、
 * 条目数与声明/真实解压体积上限、尾部填充、截断、流式大条目与回调中止清理，
 * 以及 backup-decrypt CLI 对恶意加密包的 fail-closed（无明文残留）。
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
  TarArchiveError,
} from '../src/modules/backup/tar.js';
import { encryptFile } from '../src/modules/backup/encryption.js';

const BLOCK = 512;
const BUNDLE_NAMES = ['manifest.json', 'SHA256SUMS', 'secret.key', 'subdeck.db'];
const PASS = 'test-passphrase-123456';
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'backup-decrypt.js');

interface RawEntry {
  name?: string;
  nameBytes?: Buffer;
  prefix?: string;
  typeflag?: string;
  data?: Buffer;
  size?: number;
  sizeField?: string;
  modeField?: string | Buffer;
  uidField?: string | Buffer;
  gidField?: string | Buffer;
  mtimeField?: string | Buffer;
  checksum?: 'ok' | 'bad';
  omitBody?: boolean;
}

function octal(value: number, length: number): Buffer {
  return Buffer.from(`${value.toString(8).padStart(length - 1, '0')}\0`, 'ascii');
}

function writeAscii(buffer: Buffer, text: string, offset: number, length: number): void {
  buffer.fill(0, offset, offset + length);
  buffer.write(text.slice(0, length), offset, length, 'ascii');
}

function writeNumericField(
  buffer: Buffer,
  override: string | Buffer | undefined,
  offset: number,
  length: number,
  fallback: number,
): void {
  buffer.fill(0, offset, offset + length);
  if (override === undefined) {
    octal(fallback, length).copy(buffer, offset);
    return;
  }
  const bytes = Buffer.isBuffer(override) ? override : Buffer.from(override, 'ascii');
  bytes.copy(buffer, offset, 0, Math.min(bytes.length, length));
}

function rawHeader(entry: RawEntry): Buffer {
  const block = Buffer.alloc(BLOCK);
  const nameBytes = entry.nameBytes ?? Buffer.from(entry.name ?? 'file.txt', 'utf8');
  nameBytes.copy(block, 0, 0, Math.min(nameBytes.length, 100));
  writeNumericField(block, entry.modeField, 100, 8, 0o600);
  writeNumericField(block, entry.uidField, 108, 8, 0);
  writeNumericField(block, entry.gidField, 116, 8, 0);
  if (entry.sizeField !== undefined) writeAscii(block, entry.sizeField, 124, 12);
  else octal(entry.data?.length ?? entry.size ?? 0, 12).copy(block, 124);
  writeNumericField(block, entry.mtimeField, 136, 12, 1_700_000_000);
  block.fill(0x20, 148, 156);
  block.write(entry.typeflag ?? '0', 156, 1, 'ascii');
  if (entry.prefix) writeAscii(block, entry.prefix, 345, 155);
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  const checksum = sum + (entry.checksum === 'bad' ? 1 : 0);
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return block;
}

function rawTar(entries: RawEntry[], { endBlocks = 2, trailer = Buffer.alloc(0) } = {}): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(rawHeader(entry));
    const data = entry.data ?? Buffer.alloc(0);
    if (!entry.omitBody) {
      parts.push(data);
      const padding = (BLOCK - ((entry.size ?? data.length) % BLOCK)) % BLOCK;
      parts.push(Buffer.alloc(padding));
    }
  }
  for (let index = 0; index < endBlocks; index += 1) parts.push(Buffer.alloc(BLOCK));
  parts.push(trailer);
  return Buffer.concat(parts);
}

async function assertRejectsTar(
  buffer: Buffer,
  options: Parameters<typeof readTarGzEntries>[1] = {},
  message?: RegExp,
): Promise<void> {
  await assert.rejects(
    () => readTarGzEntries(Readable.from([buffer]), options),
    (err: unknown) =>
      err instanceof TarArchiveError && (!message || message.test(String((err as Error).message))),
  );
}

function trackedIterable(chunks: Buffer[]) {
  const state = { returned: false };
  const iterable: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator](): AsyncIterator<Buffer> {
      let index = 0;
      return {
        async next() {
          if (index >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[index++] };
        },
        async return() {
          state.returned = true;
          return { done: true, value: undefined };
        },
      };
    },
  };
  return { iterable, state };
}

function legacyTar(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(rawHeader({ name: entry.name, data: entry.data }));
    parts.push(entry.data);
    const padding = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
    parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

test('既有 ustar+gzip 四件格式往返：头字段、权限、顺序、数据与尾部零块不变', async () => {
  const inputs = [
    { name: 'manifest.json', data: Buffer.from('{"schema":"subdeck.backup"}') },
    { name: 'SHA256SUMS', data: Buffer.from(`${'a'.repeat(64)}  manifest.json\n`) },
    { name: 'secret.key', data: crypto.randomBytes(32) },
    { name: 'subdeck.db', data: crypto.randomBytes(4096) },
  ];
  const archive = createTarGz(inputs, { mtime: 1_700_000_000 });
  const raw = gunzipSync(archive);
  const first = raw.subarray(0, BLOCK);
  assert.equal(first.subarray(257, 263).toString('ascii'), 'ustar\0');
  assert.equal(first.subarray(263, 265).toString('ascii'), '00');
  assert.equal(first.subarray(156, 157).toString('ascii'), '0');
  assert.equal(first.subarray(100, 108).toString('ascii'), '0000600\0');
  assert.equal(
    first.subarray(345, 500).every((byte) => byte === 0),
    true,
  );
  const read = await readTarGzEntries(Readable.from([raw]), { allowedNames: BUNDLE_NAMES });
  assert.deepEqual([...read.keys()], BUNDLE_NAMES);
  for (const item of inputs) assert.equal(read.get(item.name)?.equals(item.data), true);
  const entries: Array<{ name: string; data: Buffer }> = [];
  await readTarGzStream(Readable.from([raw]), {
    allowedNames: BUNDLE_NAMES,
    async onEntry({ name, chunks }) {
      const parts: Buffer[] = [];
      for await (const chunk of chunks) parts.push(chunk);
      entries.push({ name, data: Buffer.concat(parts) });
    },
  });
  assert.deepEqual(
    entries.map((item) => item.name),
    BUNDLE_NAMES,
  );
  assert.equal(
    raw.subarray(raw.length - 1024).every((byte) => byte === 0),
    true,
  );
});

test('既有格式兼容：独立构造的旧 ustar 归档可被新读取器解析', async () => {
  const entries = [
    { name: 'subdeck.db', data: Buffer.from('SQLite format 3\0') },
    { name: 'manifest.json', data: Buffer.from('{}') },
  ];
  const legacy = legacyTar(entries);
  const read = await readTarGzEntries(Readable.from([legacy]), { allowedNames: BUNDLE_NAMES });
  assert.equal(read.get('subdeck.db')?.toString('utf8'), 'SQLite format 3\0');
  assert.equal(read.get('manifest.json')?.toString('utf8'), '{}');
});

test('读取拒绝：mode/uid/gid/mtime 非法八进制、溢出、缺终止符与终止符后污染', async () => {
  const cases: Array<[string, RawEntry]> = [
    ['mode 非法八进制', { modeField: '9999999\0' }],
    ['mode 溢出且无终止符', { modeField: '77777777' }],
    ['mode 溢出', { modeField: '0010000\0' }],
    ['mode 缺终止符', { modeField: '00007777' }],
    [
      'mode 终止符后污染',
      { modeField: Buffer.from([0x30, 0x30, 0x36, 0x30, 0x30, 0x00, 0x78, 0x00]) },
    ],
    [
      'mode 高位非八进制字节',
      { modeField: Buffer.from([0x30, 0x30, 0x36, 0x30, 0x30, 0xb0, 0x30, 0x00]) },
    ],
    ['uid 非法八进制', { uidField: '9999999\0' }],
    ['uid 非八进制字符', { uidField: '000000a\0' }],
    ['uid 溢出且无终止符', { uidField: '77777777' }],
    ['gid 非法八进制', { gidField: '9999999\0' }],
    ['gid 缺终止符', { gidField: '00000007' }],
    ['mtime 非法八进制', { mtimeField: '99999999999\0' }],
    ['mtime 溢出且无终止符', { mtimeField: '777777777777' }],
    ['mtime 缺终止符', { mtimeField: '017000000000' }],
    [
      'mtime 终止符后污染',
      {
        mtimeField: Buffer.from([
          0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x00, 0x78,
        ]),
      },
    ],
  ];
  for (const [label, entry] of cases) {
    await assert.rejects(
      () => readTarGzEntries(Readable.from([rawTar([{ name: 'file.txt', ...entry }])]), {}),
      (err: unknown) =>
        err instanceof TarArchiveError && /头字段非法/.test(String((err as Error).message)),
      label,
    );
  }
});

test('读取接受：mode/uid/gid/mtime 合法上界与旧 ustar 四件格式', async () => {
  const four = rawTar([
    {
      name: 'manifest.json',
      data: Buffer.from('{"schema":"subdeck.backup"}'),
      modeField: octal(0o7777, 8),
      uidField: octal(0o7777777, 8),
      gidField: octal(0o7777777, 8),
      mtimeField: octal(0o77777777777, 12),
    },
    {
      name: 'SHA256SUMS',
      data: Buffer.from(''),
      modeField: '0000600\0',
      uidField: '      0\0',
      gidField: '0000000\0',
      mtimeField: '00000000000\0',
    },
    {
      name: 'secret.key',
      data: crypto.randomBytes(32),
      modeField: octal(0o600, 8),
      uidField: octal(0, 8),
      gidField: octal(0, 8),
      mtimeField: octal(1_700_000_000, 12),
    },
    { name: 'subdeck.db', data: Buffer.from('SQLite format 3\0') },
  ]);
  const entries = await readTarGzEntries(Readable.from([four]), {
    allowedNames: BUNDLE_NAMES,
  });
  assert.deepEqual([...entries.keys()], BUNDLE_NAMES);
  assert.equal(entries.get('manifest.json')?.toString('utf8'), '{"schema":"subdeck.backup"}');
  assert.equal(entries.get('subdeck.db')?.toString('utf8'), 'SQLite format 3\0');
});

test('写入校验：拒绝非法名称、重复条目、字段溢出与非法参数', () => {
  const badNames = [
    '',
    '/etc/passwd',
    '../x',
    'a/../b',
    '.',
    'a/b',
    'a\\b',
    'a\0b',
    'x'.repeat(101),
    'bad\nname',
  ];
  for (const name of badNames) {
    assert.throws(() => createTarGz([{ name, data: 'x' }]), TarArchiveError, name);
  }
  assert.throws(
    () =>
      createTarGz([
        { name: 'a', data: '1' },
        { name: 'a', data: '2' },
      ]),
    /重复条目/,
  );
  assert.throws(() => createTarGz([{ name: 'a', data: 'x', mode: 0o10000 }]), /权限非法/);
  assert.throws(() => createTarGz([{ name: 'a', data: 'x', mode: -1 }]), /权限非法/);
  assert.throws(() => createTarGz([{ name: 'a', data: 'x', mtime: -1 }]), /时间非法/);
  assert.throws(() => createTarGz([{ name: 'a', data: 'x', mtime: 8 ** 11 }]), /时间非法/);
  assert.throws(() => createTarGz('not-array'), /必须是数组/);
  assert.throws(
    () =>
      createTarGz(
        [
          { name: 'a', data: '1' },
          { name: 'b', data: '2' },
        ],
        { maxEntries: 1 },
      ),
    /数量超限/,
  );
});

test('读取拒绝：路径穿越/绝对路径/多级/反斜杠/NUL 凌乱/空名/前缀扩展', async () => {
  const cases: Array<[RawEntry, RegExp]> = [
    [{ name: '/etc/passwd' }, /路径非法/],
    [{ name: '../x' }, /路径非法/],
    [{ name: 'a/../b' }, /路径非法/],
    [{ name: './x' }, /路径非法/],
    [{ name: 'a/b' }, /单层文件/],
    [{ name: 'a\\b' }, /条目名非法/],
    [{ name: '' }, /条目名为空/],
    [{ prefix: 'dir', name: 'file' }, /前缀扩展/],
    [
      {
        nameBytes: Buffer.concat([Buffer.from('a.txt'), Buffer.from([0]), Buffer.from('x')]),
      },
      /条目名非法/,
    ],
  ];
  for (const [entry, message] of cases) {
    await assertRejectsTar(rawTar([entry]), {}, message);
  }
});

test('读取拒绝：符号链接/硬链接/目录/设备/FIFO/PAX/GNU/未知类型', async () => {
  for (const typeflag of ['1', '2', '3', '4', '5', '6', '7', 'x', 'g', 'L', 'K', 'Z']) {
    await assertRejectsTar(rawTar([{ name: 'file.txt', typeflag }]), {}, /普通文件/);
  }
  const nullTypeflag = rawHeader({ name: 'file.txt' });
  nullTypeflag.writeUInt8(0, 156);
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1)
    sum += index >= 148 && index < 156 ? 0x20 : nullTypeflag[index];
  nullTypeflag.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  const read = await readTarGzEntries(
    Readable.from([Buffer.concat([nullTypeflag, Buffer.alloc(1024)])]),
  );
  assert.equal(read.has('file.txt'), true);
});

test('读取拒绝：校验和错误、空归档、仅零块、缺结束块、截断头/体/填充', async () => {
  await assertRejectsTar(rawTar([{ name: 'file.txt', checksum: 'bad' }]), {}, /校验和失败/);
  await assertRejectsTar(Buffer.alloc(0), {}, /归档为空/);
  await assertRejectsTar(Buffer.alloc(1024), {}, /归档为空/);
  await assertRejectsTar(
    rawTar([{ name: 'file.txt', data: Buffer.from('x') }], { endBlocks: 0 }),
    {},
    /缺少结束标记/,
  );
  const valid = rawTar([{ name: 'file.txt', data: Buffer.from('hello') }]);
  await assertRejectsTar(valid.subarray(0, 100), {}, /归档被截断/);
  await assertRejectsTar(valid.subarray(0, BLOCK + 2), {}, /归档条目被截断/);
  await assertRejectsTar(valid.subarray(0, BLOCK + 5), {}, /归档条目被截断/);
  const truncatedBody = Buffer.concat([
    rawHeader({ name: 'file.txt', size: 10 }),
    Buffer.from('abc'),
  ]);
  await assertRejectsTar(truncatedBody, {}, /归档条目被截断/);
});

test('读取拒绝：尾部非零数据、尾部填充超限、非法八进制/溢出、重复与白名单外条目', async () => {
  await assertRejectsTar(
    rawTar([{ name: 'file.txt', data: Buffer.from('x') }], { trailer: Buffer.alloc(BLOCK, 1) }),
    {},
    /结束后仍有数据/,
  );
  const padded = rawTar([{ name: 'file.txt', data: Buffer.from('x') }], {
    trailer: Buffer.alloc(20480),
  });
  await assertRejectsTar(padded, {}, /尾部填充超限/);
  await assertRejectsTar(rawTar([{ name: 'file.txt', sizeField: '9abc' }]), {}, /头字段非法/);
  await assertRejectsTar(
    rawTar([{ name: 'file.txt', sizeField: '777777777777' }]),
    {},
    /头字段非法/,
  );
  await assertRejectsTar(
    rawTar([
      { name: 'a.txt', data: Buffer.from('1') },
      { name: 'a.txt', data: Buffer.from('2') },
    ]),
    {},
    /重复条目/,
  );
  await assertRejectsTar(
    rawTar([{ name: 'extra.txt', data: Buffer.from('1') }]),
    { allowedNames: BUNDLE_NAMES },
    /不允许的条目/,
  );
});

test('资源上限：条目数量、声明总大小、真实解压流字节与标准尾部填充上限', async () => {
  const two = rawTar([
    { name: 'a.txt', data: Buffer.from('1') },
    { name: 'b.txt', data: Buffer.from('2') },
  ]);
  await assertRejectsTar(two, { maxEntries: 1 }, /条目数量超限/);
  const declared = rawTar([{ name: 'a.txt', size: 100, data: Buffer.alloc(100) }]);
  await assert.rejects(
    () =>
      readTarGzStream(Readable.from([declared]), {
        maxTotalBytes: 10,
        async onEntry() {},
      }),
    /归档解压体积超限/,
  );
  await assert.rejects(
    () => readTarGzEntries(Readable.from([Buffer.alloc(200_000, 0x61)]), { maxEntryBytes: 1024 }),
    /归档解压体积超限/,
  );
  const atLimit = rawTar([{ name: 'file.txt', data: Buffer.from('x') }], {
    trailer: Buffer.alloc(20480 - 1024),
  });
  const ok = await readTarGzEntries(Readable.from([atLimit]));
  assert.equal(ok.get('file.txt')?.toString(), 'x');
});

test('流式读取：大条目分块（≤64 KiB）、跨块边界与回调抛错关闭数据源', async () => {
  const big = crypto.randomBytes(200_000);
  const raw = rawTar([{ name: 'subdeck.db', data: big }]);
  const chunks = Array.from({ length: Math.ceil(raw.length / 300) }, (_, index) =>
    raw.subarray(index * 300, (index + 1) * 300),
  );
  const sizes: number[] = [];
  const parts: Buffer[] = [];
  await readTarGzStream(Readable.from(chunks), {
    allowedNames: ['subdeck.db'],
    async onEntry({ name, chunks: entryChunks }) {
      assert.equal(name, 'subdeck.db');
      for await (const chunk of entryChunks) {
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
        async onEntry({ chunks: entryChunks }) {
          const iterator = entryChunks[Symbol.asyncIterator]();
          await iterator.next();
          throw boom;
        },
      }),
    (err: unknown) => err === boom,
  );
  assert.equal(tracked.state.returned, true, '回调抛错后必须关闭/归还数据源');
});

function runDecrypt(args: string[], env: Record<string, string | undefined>) {
  const merged = { ...process.env, ...env };
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: merged,
  });
}

async function writeEncrypted(tarGz: Buffer, dir: string, name: string): Promise<string> {
  const tarPath = path.join(dir, `${name}.tar.gz`);
  const encPath = path.join(dir, `${name}.tar.gz.enc`);
  fs.writeFileSync(tarPath, tarGz, { mode: 0o600 });
  await encryptFile({ inputPath: tarPath, outputPath: encPath, passphrase: PASS });
  return encPath;
}

test('解密 CLI：恶意 tar 加密包一律失败且无明文/临时文件残留', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tar-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cases: Array<[string, Buffer]> = [
    ['symlink', gzipSync(rawTar([{ name: 'subdeck.db', typeflag: '2' }]))],
    [
      'extra',
      gzipSync(
        rawTar([
          { name: 'subdeck.db', data: Buffer.from('x') },
          { name: 'evil', data: Buffer.from('y') },
        ]),
      ),
    ],
    [
      'oversize-manifest',
      gzipSync(rawTar([{ name: 'manifest.json', data: Buffer.alloc(1024 * 1024 + 1, 0x20) }])),
    ],
    [
      'trailing',
      gzipSync(
        rawTar([{ name: 'manifest.json', data: Buffer.from('{}') }], {
          trailer: Buffer.alloc(BLOCK, 1),
        }),
      ),
    ],
  ];
  for (const [name, tarGz] of cases) {
    const enc = await writeEncrypted(tarGz, dir, name);
    const out = path.join(dir, `out-${name}`);
    const result = runDecrypt([enc, out], { BACKUP_PASSPHRASE: PASS });
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, /备份包结构校验失败|清单条目过大/, name);
    assert.equal(fs.existsSync(out), false, `${name} 失败后不得保留输出目录`);
  }
  const leftovers = fs
    .readdirSync(dir)
    .filter((item) => item.startsWith('.subdeck-restore-') || item.endsWith('.partial'));
  assert.deepEqual(leftovers, []);
});

test('解密 CLI：四件包条目头字段非法时固定失败且无输出目录/明文残留', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tar-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cases: Array<[string, RawEntry]> = [
    ['bad-mode', { modeField: '9999999\0' }],
    ['bad-mode-overflow', { modeField: '77777777' }],
    ['bad-uid', { uidField: '9999999\0' }],
    ['bad-gid', { gidField: '9999999\0' }],
    ['bad-mtime', { mtimeField: '99999999999\0' }],
    ['bad-mtime-overflow', { mtimeField: '777777777777' }],
  ];
  for (const [name, fields] of cases) {
    const archive = rawTar(
      BUNDLE_NAMES.map((entryName) => ({
        name: entryName,
        data: Buffer.from(
          entryName === 'manifest.json' ? '{"schema":"subdeck.backup"}' : entryName,
        ),
        ...fields,
      })),
    );
    const enc = await writeEncrypted(gzipSync(archive), dir, name);
    const out = path.join(dir, `out-${name}`);
    const result = runDecrypt([enc, out], { BACKUP_PASSPHRASE: PASS });
    assert.notEqual(result.status, 0, name);
    assert.equal(result.stderr, '备份包结构校验失败\n', name);
    assert.equal(fs.existsSync(out), false, `${name} 失败后不得保留输出目录`);
  }
  const leftovers = fs
    .readdirSync(dir)
    .filter((item) => item.startsWith('.subdeck-restore-') || item.endsWith('.partial'));
  assert.deepEqual(leftovers, []);
});
