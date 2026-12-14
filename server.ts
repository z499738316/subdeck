/*
 * 进程入口（3.0）：唯一入口是 Fastify（src/entry/fastify-entry.js）。
 * 不含旧 HTTP 回退/旧库检测；未迁移的 2.10.2 库由 3.0 initDb 迁移器 fail-fast
 * （DATABASE_NOT_EMPTY_UNMIGRATED），不会回退旧入口。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  process.env.DATA_DIR ||= path.join(ROOT, 'data');
  const { runFastifyEntry } = await import('./src/entry/fastify-entry.js');
  await runFastifyEntry();
}

main().catch((err: unknown) => {
  const error = err as { name?: unknown } | null | undefined;
  const message = `启动失败：${error?.name || 'Error'}`;
  try {
    fs.writeSync(2, `${message}\n`);
  } catch {
    /* ignore */
  }
  process.exit(1);
});
