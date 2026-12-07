/* 最小 ustar + gzip 打包（仅普通文件）：备份下载用，无外部依赖。 */
import { gzipSync } from 'node:zlib';

const BLOCK = 512;

function writeOctal(buffer, value, offset, length) {
  const text = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, '0');
  buffer.write(`${text}\0`, offset, length, 'ascii');
}

function header(name, size, mode, mtime) {
  const buffer = Buffer.alloc(BLOCK);
  const encoded = Buffer.from(String(name), 'utf8');
  if (encoded.length > 100) throw new Error('归档文件名过长');
  encoded.copy(buffer, 0);
  writeOctal(buffer, mode, 100, 8);
  writeOctal(buffer, 0, 108, 8);
  writeOctal(buffer, 0, 116, 8);
  writeOctal(buffer, size, 124, 12);
  writeOctal(buffer, mtime, 136, 12);
  buffer.fill(0x20, 148, 156);
  buffer.write('0', 156, 1, 'ascii');
  buffer.write('ustar\0', 257, 6, 'ascii');
  buffer.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of buffer) sum += byte;
  buffer.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return buffer;
}

/**
 * entries: [{ name, data: Buffer, mode?: number, mtime?: number }]
 * 返回 gzip 压缩后的 tar Buffer（ustar，文件权限默认 0600）。
 */
export function createTarGz(entries, { mtime = Math.floor(Date.now() / 1000) } = {}) {
  const parts = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    parts.push(header(entry.name, data.length, entry.mode ?? 0o600, entry.mtime ?? mtime));
    parts.push(data);
    const padding = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (padding) parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}
