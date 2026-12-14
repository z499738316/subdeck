// 测试用合成源库：按冻结的 test/fixtures/2.10.2/schema.sql 建库并写入假哨兵（不 import 旧 src/db.js）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { FIXTURE_SCHEMA_PATH } from '../fixtures/2.10.2/seed.ts';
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
  const source = path.join(root, 'source.db');
  const db = new Database(source);
  db.exec(fs.readFileSync(FIXTURE_SCHEMA_PATH, 'utf8'));
  db.close();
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
