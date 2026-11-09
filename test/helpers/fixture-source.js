// 测试用合成源库：在临时 DATA_DIR 中按当前 src/db.js schema 建库并写入假哨兵。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { populateSyntheticSource } from './fixture-synthetic.js';

export async function createSyntheticSource() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-fixture-src-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  process.env.DATA_DIR = dataDir;
  process.env.SUBSTORE_EMBEDDED = 'false';
  process.env.SUB_DECK_MCP_SCHEDULER = '0';
  process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
  const { db, DB_PATH } = await import('../../src/db.js');
  db.close();
  const source = path.join(root, 'source.db');
  fs.copyFileSync(DB_PATH, source);
  fs.chmodSync(source, 0o600);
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
