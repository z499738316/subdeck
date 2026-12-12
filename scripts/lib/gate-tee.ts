#!/usr/bin/env node
// gate:test 日志 tee：把 stdin 逐块追加到日志文件并转发到 stdout（实时、块级落盘）。
// 由 runSteps 的 tee 管道调用；缺日志路径按工具错误 exit 2。
import fs from 'node:fs';

const file: string | undefined = process.argv[2];
if (!file) {
  console.error('[gate-tee] 缺少日志路径');
  process.exit(2);
}
const fd = fs.openSync(file, 'a');
process.stdin.on('data', (chunk: Buffer) => {
  fs.writeSync(fd, chunk);
  process.stdout.write(chunk);
});
process.stdin.on('end', () => {
  fs.closeSync(fd);
});
