/*
 * B3b 订阅令牌批量判定（体检 A3-③）：按名称 IN 查询 + 解密非空判定。
 * 只返回布尔集合，不返回、缓存或记录明文令牌与密文（安全审查 R16）；
 * 分块查询（≤100 名/批，安全审查 R17）。独立叶子文件：只被 repository 装配引用。
 */
import type { SqlRow } from '../../../types/db.js';
import type { SubscriptionRepositoryContext } from './repository.js';

interface TokenNameRow extends SqlRow {
  name: string;
  secret_encrypted: string | null;
}

const TOKEN_CHUNK = 100;

/** 批量判断令牌存在且能解密为非空；与 getToken 口径一致（坏密文/空串视为无令牌）。 */
export function hasTokens(ctx: SubscriptionRepositoryContext, names: string[]): Set<string> {
  const out = new Set<string>();
  const unique = [...new Set(names.map((name) => String(name)))].filter(Boolean);
  for (let index = 0; index < unique.length; index += TOKEN_CHUNK) {
    const group = unique.slice(index, index + TOKEN_CHUNK);
    const marks = group.map(() => '?').join(',');
    const rows = ctx.db
      .prepare(
        `SELECT name, secret_encrypted FROM subscription_access_tokens WHERE name IN (${marks})`,
      )
      .all(...group) as TokenNameRow[];
    for (const row of rows) {
      if (!row?.secret_encrypted) continue;
      const plain = ctx.crypto.decryptSecret(row.secret_encrypted);
      if (typeof plain === 'string' && plain) out.add(String(row.name));
    }
  }
  return out;
}
