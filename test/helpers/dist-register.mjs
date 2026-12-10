// `node --import ./test/helpers/dist-register.mjs`：加载唯一测试路径的 dist loader。
// dist 缺失时立即失败关闭（非 0），测试进程不进入源码路径。
import fs from 'node:fs';
import path from 'node:path';
import { BUILD_HINT, DIST_ROOT, isDistLoaderActive, registerDistLoader } from './dist-loader.mjs';

const REQUIRED = ['server.js', path.join('src', 'platform', 'db.js')];

for (const rel of REQUIRED) {
  const target = path.join(DIST_ROOT, rel);
  if (!fs.existsSync(target)) {
    console.error(
      `测试路径失败关闭：缺少构建产物 dist/${rel.split(path.sep).join('/')}；${BUILD_HINT}`,
    );
    process.exit(1);
  }
}

registerDistLoader();

if (!isDistLoaderActive()) {
  console.error(`测试路径失败关闭：dist loader 未生效；${BUILD_HINT}`);
  process.exit(1);
}
