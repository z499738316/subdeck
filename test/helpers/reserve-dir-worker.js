import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { reservePrivateDir } from '../../scripts/lib/migration-util.js';

/*
 * 并发备份目录回归测试 worker：所有线程在同一屏障后同时申请同名目录，
 * 申请成功后写入带线程编号的 owner 文件，再等第二个屏障删除自己的目录。
 */
const { parentDir, baseName, barrier, index } = workerData;
const view = new Int32Array(barrier);

Atomics.add(view, 0, 1);
Atomics.notify(view, 0);
Atomics.wait(view, 1, 0);

const dir = reservePrivateDir(parentDir, baseName);
fs.writeFileSync(path.join(dir, `owner-${index}.txt`), String(index), { mode: 0o600 });
parentPort.postMessage({ type: 'reserved', index, dir });
Atomics.add(view, 2, 1);
Atomics.notify(view, 2);

Atomics.wait(view, 3, 0);
fs.rmSync(dir, { recursive: true, force: true });
parentPort.postMessage({ type: 'deleted', index, dir });
