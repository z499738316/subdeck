import { parentPort, workerData } from 'node:worker_threads';
import { writePrivateTemp } from '../../scripts/lib/migration-util.js';
import {
  removeFinalRerandomReportFiles,
  removeRerandomReportTemps,
  reserveReportFiles,
} from '../../scripts/lib/rerandom-report-files.js';

/*
 * N7 并发报告占位回归测试 worker：
 *
 * 所有线程在屏障后同时用同一 runStamp 抢占报告文件名；先就绪的线程拿到
 * 基础名，其余线程必须自动改用 -2、-3…。写入带线程编号的临时报告后：
 * 偶数线程先清理自己的最终占位与临时文件，奇数线程的文件必须仍然存在；
 * 之后奇数线程再清理。用于证明并发进程不会覆盖/误删他人报告。
 */
const { workspaceRoot, runStamp, barrier, index } = workerData;
const view = new Int32Array(barrier);

Atomics.add(view, 0, 1);
Atomics.notify(view, 0);
Atomics.wait(view, 1, 0);

const files = reserveReportFiles(workspaceRoot, runStamp);
writePrivateTemp(
  files.tempJson,
  `${JSON.stringify({ schema: 'subdeck.slug-rerandom', worker: index })}\n`,
);
writePrivateTemp(files.tempMarkdown, `worker ${index}\n`);
parentPort.postMessage({
  type: 'reserved',
  index,
  json: files.jsonPath,
  markdown: files.markdownPath,
  tempJson: files.tempJson,
  tempMarkdown: files.tempMarkdown,
});
Atomics.add(view, 2, 1);
Atomics.notify(view, 2);

if (index % 2 === 0) {
  Atomics.wait(view, 3, 0);
  removeFinalRerandomReportFiles(files);
  removeRerandomReportTemps(files);
  parentPort.postMessage({ type: 'deleted', index, json: files.jsonPath });
  Atomics.add(view, 4, 1);
  Atomics.notify(view, 4);
} else {
  Atomics.wait(view, 5, 0);
  removeFinalRerandomReportFiles(files);
  removeRerandomReportTemps(files);
  parentPort.postMessage({ type: 'deleted', index, json: files.jsonPath });
  Atomics.add(view, 6, 1);
  Atomics.notify(view, 6);
}
