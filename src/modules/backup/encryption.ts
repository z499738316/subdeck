/*
 * 备份包加密（R08）：AES-256-GCM + scrypt（显式 N/r/p/keyLen/maxmem），每包新 salt+nonce，
 * AAD 覆盖完整 64 字节包头（magic/version/KDF 参数/salt/nonce）。流式加解密，不整体读入内存。
 *
 * 包头布局（大端）：
 *   0..7   magic "SDBAKENC"
 *   8      version = 1
 *   9      kdf = 1 (scrypt)
 *   10..13 N
 *   14..17 r
 *   18..21 p
 *   22..25 keyLen
 *   26..41 salt (16)
 *   42..53 nonce (12)
 *   54..63 reserved (10, 全 0)
 * 密文后追加 16 字节 GCM tag。
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { defaultFsOps } from './fs-ops.js';
import type { FsOps } from './fs-ops.js';

export type KdfParams = { N: number; r: number; p: number; keyLen: number; maxmem?: number };
export type ParsedHeader = { kdf: KdfParams; salt: Buffer; nonce: Buffer };
export type CryptoFileOptions = {
  inputPath: string;
  outputPath: string;
  passphrase: unknown;
  kdf?: KdfParams;
  fsOps?: FsOps;
};

const scryptAsync = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

export const ENCRYPTED_MAGIC = 'SDBAKENC';
export const ENCRYPTION_VERSION = 1;
export const HEADER_BYTES = 64;
export const TAG_BYTES = 16;
export const SALT_BYTES = 16;
export const NONCE_BYTES = 12;
export const DEFAULT_KDF: KdfParams = Object.freeze({
  N: 1 << 17,
  r: 8,
  p: 1,
  keyLen: 32,
  maxmem: 256 * 1024 * 1024,
});
const N_BOUNDS = { min: 1 << 14, max: 1 << 20 };
const R_BOUNDS = { min: 1, max: 16 };
const P_BOUNDS = { min: 1, max: 16 };

export class BackupCryptoError extends Error {
  declare code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'BackupCryptoError';
    this.code = code;
  }
}

export function buildHeader({
  salt,
  nonce,
  kdf = DEFAULT_KDF,
}: {
  salt: Buffer;
  nonce: Buffer;
  kdf?: KdfParams;
}): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write(ENCRYPTED_MAGIC, 0, 'ascii');
  header.writeUInt8(ENCRYPTION_VERSION, 8);
  header.writeUInt8(1, 9);
  header.writeUInt32BE(kdf.N, 10);
  header.writeUInt32BE(kdf.r, 14);
  header.writeUInt32BE(kdf.p, 18);
  header.writeUInt32BE(kdf.keyLen, 22);
  salt.copy(header, 26);
  nonce.copy(header, 42);
  return header;
}

export function parseHeader(buffer: Buffer): ParsedHeader {
  if (!Buffer.isBuffer(buffer) || buffer.length !== HEADER_BYTES) {
    throw new BackupCryptoError('format', '加密包头部不完整');
  }
  if (buffer.toString('ascii', 0, 8) !== ENCRYPTED_MAGIC) {
    throw new BackupCryptoError('format', '不是本产品的加密备份包');
  }
  if (buffer.readUInt8(8) !== ENCRYPTION_VERSION) {
    throw new BackupCryptoError('format', '加密包版本不支持');
  }
  if (buffer.readUInt8(9) !== 1) throw new BackupCryptoError('format', '不支持的派生算法');
  const kdf = {
    N: buffer.readUInt32BE(10),
    r: buffer.readUInt32BE(14),
    p: buffer.readUInt32BE(18),
    keyLen: buffer.readUInt32BE(22),
  };
  if (kdf.N < N_BOUNDS.min || kdf.N > N_BOUNDS.max) {
    throw new BackupCryptoError('format', '加密包 KDF 参数异常');
  }
  if (kdf.r < R_BOUNDS.min || kdf.r > R_BOUNDS.max) {
    throw new BackupCryptoError('format', '加密包 KDF 参数异常');
  }
  if (kdf.p < P_BOUNDS.min || kdf.p > P_BOUNDS.max) {
    throw new BackupCryptoError('format', '加密包 KDF 参数异常');
  }
  if (kdf.keyLen !== 32) throw new BackupCryptoError('format', '加密包密钥长度异常');
  return {
    kdf,
    salt: Buffer.from(buffer.subarray(26, 42)),
    nonce: Buffer.from(buffer.subarray(42, 54)),
  };
}

async function deriveKey(passphrase: unknown, salt: Buffer, kdf: KdfParams): Promise<Buffer> {
  return scryptAsync(String(passphrase), salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: Math.max(kdf.maxmem ?? 0, 128 * kdf.N * kdf.r * 2),
  });
}

function writeFully(fsOps: FsOps, fd: number, buffer: Buffer): void {
  let offset = 0;
  while (offset < buffer.length) {
    offset += fsOps.writeSync(fd, buffer, offset, buffer.length - offset, null);
  }
}

/**
 * 加密文件到 outputPath（0600、wx 不覆盖）。失败删除输出，不留下半成品。
 */
export async function encryptFile({
  inputPath,
  outputPath,
  passphrase,
  kdf = DEFAULT_KDF,
  fsOps = defaultFsOps,
}: CryptoFileOptions): Promise<{ bytes: number }> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new BackupCryptoError('passphrase', '缺少加密口令');
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const nonce = crypto.randomBytes(NONCE_BYTES);
  const header = buildHeader({ salt, nonce, kdf });
  const key = await deriveKey(passphrase, salt, kdf);
  let fd: number | null = null;
  try {
    fd = fsOps.openSync(outputPath, 'wx', 0o600);
    writeFully(fsOps, fd, header);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(header);
    for await (const chunk of fsOps.createReadStream(inputPath)) {
      const encrypted = cipher.update(chunk);
      if (encrypted.length) writeFully(fsOps, fd, encrypted);
    }
    const tail = cipher.final();
    if (tail.length) writeFully(fsOps, fd, tail);
    writeFully(fsOps, fd, cipher.getAuthTag());
    fsOps.fsyncSync(fd);
    fsOps.closeSync(fd);
    fd = null;
    try {
      fsOps.chmodSync(outputPath, 0o600);
    } catch {
      /* 权限加固失败不改变可用性 */
    }
    return { bytes: fsOps.statSync(outputPath).size };
  } catch (err) {
    if (fd !== null) {
      try {
        fsOps.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fsOps.rmSync(outputPath, { force: true });
    } catch {
      /* ignore */
    }
    if (err instanceof BackupCryptoError) throw err;
    throw new BackupCryptoError('encrypt', '加密备份包失败');
  }
}

function inspectEncryptedInput(inputPath: string, fsOps: FsOps): { size: number } {
  let stat: ReturnType<FsOps['lstatSync']>;
  try {
    stat = fsOps.lstatSync(inputPath);
  } catch {
    throw new BackupCryptoError('format', '加密包不可读');
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new BackupCryptoError('format', '加密包必须是普通文件');
  }
  if (stat.size < HEADER_BYTES + TAG_BYTES) {
    throw new BackupCryptoError('format', '加密包长度异常');
  }
  return stat;
}

function readHeaderAndTag(
  inputPath: string,
  stat: { size: number },
  fsOps: FsOps,
): { header: Buffer; tag: Buffer } & ParsedHeader {
  const fd = fsOps.openSync(inputPath, 'r');
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    if (fsOps.readSync(fd, header, 0, HEADER_BYTES, 0) !== HEADER_BYTES) {
      throw new BackupCryptoError('format', '加密包头部不完整');
    }
    const parsed = parseHeader(header);
    const tag = Buffer.alloc(TAG_BYTES);
    fsOps.readSync(fd, tag, 0, TAG_BYTES, stat.size - TAG_BYTES);
    return { header, tag, ...parsed };
  } finally {
    fsOps.closeSync(fd);
  }
}

type DecryptStreamOptions = {
  inputPath: string;
  outputPath: string;
  header: Buffer;
  tag: Buffer;
  key: Buffer;
  nonce: Buffer;
  size: number;
  fsOps: FsOps;
};

async function decryptStream({
  inputPath,
  outputPath,
  header,
  tag,
  key,
  nonce,
  size,
  fsOps,
}: DecryptStreamOptions): Promise<void> {
  let out: number;
  try {
    out = fsOps.openSync(outputPath, 'wx', 0o600);
  } catch {
    throw new BackupCryptoError('output', '输出文件已存在或不可写');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    const start = HEADER_BYTES;
    const end = size - TAG_BYTES - 1;
    if (start <= end) {
      for await (const chunk of fsOps.createReadStream(inputPath, { start, end })) {
        const plain = decipher.update(chunk);
        if (plain.length) writeFully(fsOps, out, plain);
      }
    }
    const tail = decipher.final();
    if (tail.length) writeFully(fsOps, out, tail);
    fsOps.fsyncSync(out);
    fsOps.closeSync(out);
  } catch (err) {
    try {
      fsOps.closeSync(out);
    } catch {
      /* ignore */
    }
    try {
      fsOps.rmSync(outputPath, { force: true });
    } catch {
      /* ignore */
    }
    if (err instanceof BackupCryptoError) throw err;
    throw new BackupCryptoError('auth', '口令错误或加密包已损坏');
  }
  try {
    fsOps.chmodSync(outputPath, 0o600);
  } catch {
    /* ignore */
  }
}

/**
 * 解密加密包到 outputPath（0600、wx 不覆盖）。先完成 GCM 认证再原子发布：
 * 认证失败时删除输出、不留下任何明文。
 */
export async function decryptFile({
  inputPath,
  outputPath,
  passphrase,
  fsOps = defaultFsOps,
}: CryptoFileOptions): Promise<{ bytes: number }> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new BackupCryptoError('passphrase', '缺少解密口令');
  }
  const stat = inspectEncryptedInput(inputPath, fsOps);
  try {
    const { header, tag, kdf, salt, nonce } = readHeaderAndTag(inputPath, stat, fsOps);
    const key = await deriveKey(passphrase, salt, kdf);
    await decryptStream({
      inputPath,
      outputPath,
      header,
      tag,
      key,
      nonce,
      size: stat.size,
      fsOps,
    });
    return { bytes: fsOps.statSync(outputPath).size };
  } catch (err) {
    if (err instanceof BackupCryptoError) throw err;
    throw new BackupCryptoError('format', '加密包不可读或格式不支持');
  }
}
