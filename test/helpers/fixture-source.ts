// 测试用合成源库：临时 DATA_DIR + initDb 重放全链迁移（initDb 无上限参数，实际重放
// 001..021 全部；注释中的 001..018 为历史残留——全链 70 表、
// schema_migrations 为 runner 实建的 4 列）后拷出 db 文件，再写入固定假哨兵。
// 不 import 2.10.2 冻结夹具（test/fixtures/2.10.2/** 保持不动，仅服务 legacy 用例）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { populateSyntheticSource } from './fixture-synthetic.ts';

export function createSyntheticSource(): {
  root: string;
  source: string;
  prodKey: Buffer;
  tokens: ReturnType<typeof populateSyntheticSource>;
  cleanup: () => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-fixture-src-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  process.env.DATA_DIR = dataDir;
  process.env.SUBSTORE_EMBEDDED = 'false';
  process.env.SUB_DECK_MCP_SCHEDULER = '0';
  process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
  const { db, dbPath } = initDb({ dataDir });
  db.close();
  const source = path.join(root, 'source.db');
  fs.copyFileSync(dbPath, source);
  fs.chmodSync(source, 0o600);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    fs.rmSync(`${source}${suffix}`, { force: true });
  }
  const prodKey = crypto.randomBytes(32);
  const tokens = populateSyntheticSource(source, { prodKey });
  for (const suffix of ['-wal', '-shm']) fs.rmSync(`${source}${suffix}`, { force: true });
  return {
    root,
    source,
    prodKey,
    tokens,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
