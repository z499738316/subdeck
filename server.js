/*
 * 进程入口（B6a）：默认 Fastify（src/entry/fastify-entry.js）；旧 HTTP 只在
 * SUB_DECK_LEGACY_HTTP 严格等于 '1' 时动态加载，且目标库含 3.0 schema_migrations
 * 时 fail-fast（不支持 3.0 库与旧入口混跑）。默认分支不静态 import 旧层。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function isLegacyEnabled() {
  return process.env.SUB_DECK_LEGACY_HTTP === '1';
}

function dataDir() {
  return path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
}

async function detectThreePointZeroDatabase(dir) {
  const dbPath = path.join(dir, 'subdeck.db');
  if (!fs.existsSync(dbPath)) return false;
  let Database;
  try {
    ({ Database } = await import('node:sqlite'));
  } catch {
    return false;
  }
  let db;
  try {
    db = new Database(dbPath, { readOnly: true });
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    return Boolean(row);
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  if (isLegacyEnabled()) {
    if (await detectThreePointZeroDatabase(dataDir())) {
      console.error(
        '旧 HTTP 入口不支持 3.0 数据库（检测到 schema_migrations）。请使用 2.10.2 数据/备份，或去掉 SUB_DECK_LEGACY_HTTP。',
      );
      process.exit(1);
    }
    await import('./src/entry/legacy-entry.js');
    return;
  }
  const { runFastifyEntry } = await import('./src/entry/fastify-entry.js');
  await runFastifyEntry();
}

main().catch((err) => {
  console.error(`启动失败：${err?.name || 'Error'}`);
  process.exit(1);
});
