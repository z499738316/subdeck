/*
 * 备份模块的可注入 fs 门面（测试 seam）：默认直连 node:fs。
 * 生产代码只通过这里的函数访问备份目录/临时包，测试可整体替换或覆盖单个方法
 * （ENOSPC/EACCES/重命名失败等），不需要 root 才能复现的 chmod。
 */
import fs from 'node:fs';

export const defaultFsOps = Object.freeze({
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
  readFileSync: (target, options) => fs.readFileSync(target, options),
  writeFileSync: (target, data, options) => fs.writeFileSync(target, data, options),
  copyFileSync: (from, to) => fs.copyFileSync(from, to),
});

/** 允许 tests 覆盖部分方法；未覆盖的继续使用默认实现。 */
export function withFsOps(overrides = {}) {
  return { ...defaultFsOps, ...overrides };
}
