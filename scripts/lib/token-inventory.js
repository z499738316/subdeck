import fs from 'node:fs';
import path from 'node:path';
import {
  chmodPrivateFile,
  makePrivateDir,
  randomId,
  uniquePath,
  writePrivateTemp,
} from './migration-util.js';
import { buildTokenInventory } from './token-plan.js';

/*
 * 迁移脚本共用的 Token 清单写入：先在 0600 临时文件写完整清单，
 * 提交后补 sha256_after 并原子改名；失败路径由调用方清理 .tmp 文件。
 * 提交后 rename 失败时，--recover 会校验清单与库一致后继续改名。
 */

const INVENTORY_PATTERN = /^\.access-tokens-.*\.json\.tmp-/;

export function writeTokenInventory(secretsDir, runStamp, { kind, shaBefore, entries }) {
  makePrivateDir(secretsDir);
  const final = uniquePath(path.join(secretsDir, `access-tokens-${runStamp}.json`));
  const temp = path.join(secretsDir, `.${path.basename(final)}.tmp-${process.pid}-${randomId()}`);
  const inventory = buildTokenInventory({
    mode: 'apply',
    database: { kind, sha256_before: shaBefore, sha256_after: '' },
    entries,
    generatedAt: new Date().toISOString(),
  });
  writePrivateTemp(temp, `${JSON.stringify(inventory, null, 2)}\n`);
  return { final, temp };
}

export function finishTokenInventory(inventory, shaAfter) {
  if (!inventory) return '';
  const parsed = JSON.parse(fs.readFileSync(inventory.temp, 'utf8'));
  parsed.database.sha256_after = shaAfter;
  writePrivateTemp(inventory.temp, `${JSON.stringify(parsed, null, 2)}\n`);
  fs.renameSync(inventory.temp, inventory.final);
  chmodPrivateFile(inventory.final);
  return inventory.final;
}

export function findPendingTokenInventories(secretsDir) {
  if (!fs.existsSync(secretsDir)) return [];
  return fs
    .readdirSync(secretsDir)
    .filter((name) => INVENTORY_PATTERN.test(name))
    .map((name) => ({
      temp: path.join(secretsDir, name),
      final: path.join(secretsDir, name.slice(1).split('.tmp-')[0]),
    }))
    .sort((left, right) => left.temp.localeCompare(right.temp));
}

/** 恢复前校验：清单里每个新生成的明文 Token 必须与当前库一致。 */
export function verifyTokenInventoryAgainstDatabase(db, inventory) {
  if (
    inventory?.schema !== 'subdeck.access-token-migration' ||
    inventory.mode !== 'apply' ||
    !Array.isArray(inventory.entries)
  ) {
    throw new Error('临时 Token 清单格式不正确，拒绝恢复');
  }
  for (const entry of inventory.entries) {
    if (entry.action !== 'created') continue;
    const row = db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(entry.id);
    if (String(row?.access_token || '') !== entry.token) {
      throw new Error(`临时 Token 清单与当前数据库不一致（aggregates id=${entry.id}），拒绝恢复`);
    }
  }
}
