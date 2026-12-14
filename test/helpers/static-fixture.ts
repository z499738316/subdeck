/*
 * 静态层测试夹具：临时 static root + 根外哨兵 + 符号链接。
 * 不写仓库 public/，不依赖构建产物。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OUTSIDE_SENTINEL = 'B0-OUTSIDE-SENTINEL-DO-NOT-SERVE';

type StaticFixture = {
  root: string;
  outside: string;
  files: Record<string, string | Buffer>;
  indexHtml: string;
  cleanup(): void;
};

export function createStaticFixture(prefix = 'subdeck-b0-static-'): StaticFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}outside-`));
  const files = {
    'index.html': '<!doctype html>\n<div id="root"></div>\n',
    'assets/app.js': "console.log('b0');\n",
    'assets/app.css': 'body { color: #000; }\n',
    'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>\n',
    'data.bin': Buffer.from([0x00, 0x01, 0x02, 0x7f]),
    'agent/linux-amd64': 'B0-AGENT-ARTIFACT',
    'agent/linux-amd64.sig': 'B0-AGENT-SIGNATURE',
    'agent/install.sh': '#!/bin/sh\necho b0\n',
  };
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  fs.writeFileSync(path.join(outside, 'secret.txt'), OUTSIDE_SENTINEL);
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  return {
    root,
    outside,
    files,
    indexHtml: files['index.html'],
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    },
  };
}
