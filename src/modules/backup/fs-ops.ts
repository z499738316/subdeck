/*
 * 备份模块的可注入 fs 门面（测试 seam）：默认直连 node:fs。
 * 生产代码只通过这里的函数访问备份目录/临时包，测试可整体替换或覆盖单个方法
 * （ENOSPC/EACCES/重命名失败等），不需要 root 才能复现的 chmod。
 */
import fs from 'node:fs';
import type { Dirent, Stats } from 'node:fs';

/** 备份模块消费的流视图：只用结构类型，不新增流模块导入，保持既有 node 白名单口径。 */
export type BackupReadStream = {
  on(event: 'error', listener: (err: Error) => void): unknown;
  pipe(destination: unknown): unknown;
  destroy(error?: Error): unknown;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
};
export type BackupWriteStream = {
  on(event: 'error', listener: (err: Error) => void): unknown;
  write(chunk: unknown): unknown;
  end(): unknown;
  destroy(error?: Error): unknown;
};

export type FsOps = {
  lstatSync(target: string): Stats;
  statSync(target: string, options?: undefined): Stats;
  realpathSync(target: string): string;
  mkdirSync(target: string, options: { recursive?: boolean; mode?: number }): void;
  readdirSync(target: string, options: { withFileTypes: true }): Array<string | Dirent>;
  rmSync(target: string, options: { recursive?: boolean; force?: boolean }): void;
  renameSync(from: string, to: string): void;
  chmodSync(target: string, mode: number): void;
  openSync(target: string, flags: string, mode?: number): number;
  writeSync(
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): number;
  readSync(
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): number;
  closeSync(fd: number): void;
  fsyncSync(fd: number): void;
  createReadStream(target: string, options?: { start?: number; end?: number }): BackupReadStream;
  createWriteStream(target: string, options?: Record<string, unknown>): BackupWriteStream;
  readFileSync(target: string): Buffer;
  writeFileSync(target: string, data: Buffer | string, options?: Record<string, unknown>): void;
  copyFileSync(from: string, to: string): void;
};

export const defaultFsOps: FsOps = Object.freeze({
  lstatSync: (target) => fs.lstatSync(target),
  statSync: (target, options) => fs.statSync(target, options),
  realpathSync: (target) => fs.realpathSync(target),
  mkdirSync: (target, options) => fs.mkdirSync(target, options),
  readdirSync: (target, options) => fs.readdirSync(target, options),
  rmSync: (target, options) => fs.rmSync(target, options),
  renameSync: (from, to) => fs.renameSync(from, to),
  chmodSync: (target, mode) => fs.chmodSync(target, mode),
  openSync: (target, flags, mode) => fs.openSync(target, flags, mode),
  writeSync: (fd, buffer, offset, length, position) =>
    fs.writeSync(fd, buffer, offset, length, position),
  readSync: (fd, buffer, offset, length, position) =>
    fs.readSync(fd, buffer, offset, length, position),
  closeSync: (fd) => fs.closeSync(fd),
  fsyncSync: (fd) => fs.fsyncSync(fd),
  createReadStream: (target, options) => fs.createReadStream(target, options),
  createWriteStream: (target, options) => fs.createWriteStream(target, options),
  readFileSync: (target) => fs.readFileSync(target),
  writeFileSync: (target, data, options) => fs.writeFileSync(target, data, options),
  copyFileSync: (from, to) => fs.copyFileSync(from, to),
});

/** 允许 tests 覆盖部分方法；未覆盖的继续使用默认实现。 */
export function withFsOps(overrides: Partial<FsOps> = {}): FsOps {
  return { ...defaultFsOps, ...overrides };
}
