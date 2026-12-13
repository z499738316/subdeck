import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Stats } from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { Gzip } from 'node:zlib';
import { HttpError } from '../../infra/errors.js';

/*
 * 离线安装包生成（2.8.1）：`subdeck-agent-<主机名>-<版本>.tar.gz`。
 *
 * - 恰好 4 个根级条目：install.sh、linux-amd64、linux-arm64、SHA256SUMS；
 * - install.sh 为带 token/基地址/版本/探测目标的生成脚本，清单覆盖三文件；
 * - tar 头固定 mtime/uid/gid，二进制以流读出、经 gzip 直接写响应，不在内存里
 *   拼整包；哈希预计算同样流式读取；
 * - 不落任何含 token 的临时文件；产物缺失返回 503。
 */

const BLOCK = 512;
const ENTRY_MODE: Readonly<Record<string, number>> = {
  'install.sh': 0o755,
  'linux-amd64': 0o755,
  'linux-arm64': 0o755,
};
const SUMS_MODE = 0o644;

interface InlineEntry {
  name: string;
  content: Buffer;
  size: number;
  mode: number;
}

interface FileEntry {
  name: string;
  path: string;
  size: number;
  mode: number;
  content?: undefined;
}

type OfflinePackageEntry = InlineEntry | FileEntry;

interface OfflinePackageInput {
  installScript: string;
  binaryPaths: Record<string, string>;
}

interface BinaryEntry {
  name: string;
  path: string;
  size: number;
  sha256: string;
}

function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
  const text = Math.floor(value)
    .toString(8)
    .padStart(length - 1, '0')
    .slice(-(length - 1));
  buffer.write(text, offset, length - 1, 'ascii');
  buffer[offset + length - 1] = 0;
}

/** ustar 头：name ≤100 字节；mtime/uid/gid 固定 0，保证同输入同包。 */
export function buildTarHeader({
  name,
  size,
  mode,
}: {
  name: string;
  size: number;
  mode: number;
}): Buffer {
  const header = Buffer.alloc(BLOCK, 0);
  header.write(name, 0, 100, 'utf8');
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

export function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk: Buffer) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function statBinary(filePath: string, label: string): Stats {
  let stat: Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new HttpError(503, `采集器产物 ${label} 不可用，请确认产物已构建`);
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) {
    throw new HttpError(503, `采集器产物 ${label} 不可用，请确认产物已构建`);
  }
  return stat;
}

async function prepareEntries({
  installScript,
  binaryPaths,
}: OfflinePackageInput): Promise<OfflinePackageEntry[]> {
  const installBuffer = Buffer.from(String(installScript), 'utf8');
  const binaries: BinaryEntry[] = [];
  for (const [name, filePath] of Object.entries(binaryPaths)) {
    const stat = statBinary(filePath, name);
    binaries.push({ name, path: filePath, size: stat.size, sha256: await sha256File(filePath) });
  }
  const sums = [
    `${crypto.createHash('sha256').update(installBuffer).digest('hex')}  install.sh`,
    ...binaries.map((entry) => `${entry.sha256}  ${entry.name}`),
  ].join('\n');
  const sumsBuffer = Buffer.from(`${sums}\n`, 'utf8');
  return [
    { name: 'install.sh', content: installBuffer, size: installBuffer.length, mode: 0o755 },
    ...binaries.map((entry): FileEntry => ({
      name: entry.name,
      path: entry.path,
      size: entry.size,
      mode: ENTRY_MODE[entry.name],
    })),
    { name: 'SHA256SUMS', content: sumsBuffer, size: sumsBuffer.length, mode: SUMS_MODE },
  ];
}

/** 计算清单并返回 4 个 tar 条目（二进制只读取哈希，不整文件入内存）。 */
export function prepareOfflinePackage({
  installScript,
  binaryPaths,
}: OfflinePackageInput): Promise<OfflinePackageEntry[]> {
  return prepareEntries({ installScript, binaryPaths });
}

async function* tarBlocks(entries: Iterable<OfflinePackageEntry>): AsyncGenerator<Buffer> {
  for (const entry of entries) {
    yield buildTarHeader(entry);
    if (entry.content) {
      yield entry.content;
    } else {
      const fileEntry = entry as FileEntry;
      for await (const chunk of fs.createReadStream(fileEntry.path)) yield chunk;
    }
    const remainder = entry.size % BLOCK;
    if (remainder) yield Buffer.alloc(BLOCK - remainder);
  }
  yield Buffer.alloc(BLOCK * 2);
}

/** gzip 输出流；调用方负责 pipe 到响应并处理错误/断开。 */
export function createOfflinePackageStream(entries: unknown): Gzip {
  const gzip = zlib.createGzip({ level: 6 });
  const source = Readable.from(tarBlocks(entries as Iterable<OfflinePackageEntry>));
  source.on('error', (error: Error) => gzip.destroy(error));
  source.pipe(gzip);
  return gzip;
}
