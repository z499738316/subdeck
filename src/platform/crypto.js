/*
 * 平台密钥校验（B2-AC-04 / R12）。
 *
 * 只做“读取已有 key + 样例解密”，绝不生成 key：
 * - 空库/所有密文为空：无 key 也能通过；
 * - 存在密文且有值：key 缺失/长度非 32/样例解密失败分别给出稳定错误码；
 * - 错误只给表/列/错误码与固定恢复指引，不回显密文、明文或绝对路径。
 *
 * 密文格式与 2.10.2 一致：AES-256-GCM，`v1.<iv>.<tag>.<data>`（base64url）。
 * 本模块不 import src/infra/crypto.js，避免其 getSecretKey() 在缺失时生成新 key。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { PlatformError } from './errors.js';

export const RECOVERY_GUIDANCE = '从与数据库成对的备份恢复 secret.key，不要生成新 key';

export const CIPHERTEXT_COLUMNS = Object.freeze([
  Object.freeze({ table: 'resource_versions', column: 'payload_encrypted' }),
  Object.freeze({ table: 'ai_upstream_keys', column: 'key_cipher' }),
  Object.freeze({ table: 'aggregate_access_keys', column: 'key_cipher' }),
  Object.freeze({ table: 'subscription_access_tokens', column: 'secret_encrypted' }),
  Object.freeze({ table: 'notification_channels', column: 'config_encrypted' }),
  Object.freeze({ table: 'mcp_servers', column: 'config_cipher' }),
  Object.freeze({ table: 'mcp_aggregation_servers', column: 'config_cipher' }),
  Object.freeze({ table: 'hosts', column: 'token_cipher' }),
  Object.freeze({ table: 'service_monitors', column: 'target_cipher' }),
  Object.freeze({ table: 'service_monitors', column: 'target_summary_cipher' }),
]);

export const SETTINGS_CIPHERTEXT_KEYS = Object.freeze([
  'ai_api_key',
  'monitor_status_page_token_cipher',
  'auth_2fa_secret_cipher',
  'auth_2fa_pending_cipher',
  'backup_remote_username_cipher',
  'backup_remote_password_cipher',
]);

const SAMPLE_LIMIT = 5;

/** @typedef {{ table: string, column: string, values: string[] }} CiphertextSample */

/**
 * @param {string | Uint8Array} value 待摘要内容（字符串或 Buffer/TypedArray）
 * @returns {string} 小写十六进制 SHA-256
 */
export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * @param {string} filePath 文件路径
 * @returns {string} 文件字节的小写十六进制 SHA-256
 */
export function sha256File(filePath) {
  return sha256Hex(fs.readFileSync(filePath));
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @returns {boolean}
 */
function tableExists(db, table) {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @returns {Set<NodeSqliteOutputValue>} 列名集合
 */
function tableColumns(db, table) {
  return new Set(
    db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .map((row) => row.name),
  );
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @param {string} column 列名
 * @returns {string[]} 该列的非空字符串样本（最多 SAMPLE_LIMIT 条）
 */
function columnSamples(db, table, column) {
  const sql = `SELECT "${column}" AS value FROM "${table}" WHERE "${column}" IS NOT NULL AND "${column}" <> '' LIMIT ${SAMPLE_LIMIT}`;
  // filter 已保证只剩非空字符串；SQLOutputValue[] 在此收窄为 string[]。
  return /** @type {string[]} */ (
    db
      .prepare(sql)
      .all()
      .map((row) => row.value)
      .filter((value) => typeof value === 'string' && value.length > 0)
  );
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} key settings 键名
 * @returns {string[]} 该键的非空字符串值样本
 */
function settingsSamples(db, key) {
  // filter 已保证只剩非空字符串；SQLOutputValue[] 在此收窄为 string[]。
  return /** @type {string[]} */ (
    db
      .prepare("SELECT value FROM settings WHERE key = ? AND value <> '' LIMIT 1")
      .all(key)
      .map((row) => row.value)
      .filter((value) => typeof value === 'string' && value.length > 0)
  );
}

/**
 * 枚举“实际存在的密文样例”：只对非空值取样，settings 只认登记的密文键，
 * 不把整个 settings.value 当密文。
 * 返回 [{ table, column, values }]，values 最多 5 条。
 * @param {NodeSqliteDatabase} db 数据库连接
 * @returns {CiphertextSample[]}
 */
export function collectCiphertextSamples(db) {
  const samples = [];
  for (const location of CIPHERTEXT_COLUMNS) {
    if (!tableExists(db, location.table)) continue;
    if (!tableColumns(db, location.table).has(location.column)) continue;
    const values = columnSamples(db, location.table, location.column);
    if (values.length) samples.push({ ...location, values });
  }
  if (tableExists(db, 'settings')) {
    for (const key of SETTINGS_CIPHERTEXT_KEYS) {
      const values = settingsSamples(db, key);
      if (values.length) samples.push({ table: 'settings', column: key, values });
    }
  }
  return samples;
}

/**
 * AES-256-GCM 解密（v1 格式）；任何格式/密钥错误返回 null，不抛错。
 * @param {Buffer} key 32 字节密钥
 * @param {string} payload `v1.<iv>.<tag>.<data>` 密文
 * @returns {string | null} 明文；格式/密钥错误时为 null
 */
export function decryptCiphertext(key, payload) {
  try {
    const [version, ivB64, tagB64, dataB64] = String(payload).split('.');
    if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) return null;
    if (!Buffer.isBuffer(key) || key.length !== 32) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * AES-256-GCM 加密（v1 格式）。仅供夹具/测试与未来平台写入复用，不读取/生成 key。
 * @param {Buffer} key 32 字节密钥
 * @param {string} plain 明文
 * @returns {string} `v1.<iv>.<tag>.<data>` 密文
 */
export function encryptCiphertext(key, plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * 读取 secret.key 状态（不生成）：
 * - { present: false }
 * - { present: true, key, valid: true }
 * - { present: true, key, valid: false, length }
 * 符号链接/非普通文件视为 SECRET_KEY_UNREADABLE（不跟随读取目标）。
 * @param {string} keyPath secret.key 绝对路径
 * @returns {{ present: false } | { present: true, key: Buffer, valid: boolean, length: number }}
 */
export function inspectSecretKeyFile(keyPath) {
  let stat;
  try {
    stat = fs.lstatSync(keyPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { present: false };
    throw new PlatformError('SECRET_KEY_UNREADABLE', 'secret.key 不可访问', { cause: err });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new PlatformError('SECRET_KEY_UNREADABLE', 'secret.key 必须是普通文件（不允许符号链接）');
  }
  let key;
  try {
    key = fs.readFileSync(keyPath);
  } catch (err) {
    throw new PlatformError('SECRET_KEY_UNREADABLE', 'secret.key 不可读', { cause: err });
  }
  if (key.length !== 32) {
    return { present: true, key, valid: false, length: key.length };
  }
  return { present: true, key, valid: true, length: 32 };
}

/**
 * @param {CiphertextSample[]} samples 密文样例
 * @param {number} index 优先展示的样例下标
 * @returns {{ table?: string, column?: string }}
 */
function firstLocation(samples, index) {
  const sample = samples[index] ?? samples[0];
  if (!sample) return {};
  return { table: sample.table, column: sample.column };
}

/**
 * @param {CiphertextSample[]} samples 密文样例
 * @param {number} index 优先展示的样例下标
 * @returns {PlatformError}
 */
function missingKeyError(samples, index) {
  const location = firstLocation(samples, index);
  return new PlatformError(
    'SECRET_KEY_MISSING',
    `数据库中存在密文但 secret.key 缺失（表 ${location.table}，列 ${location.column}）；${RECOVERY_GUIDANCE}`,
    { table: location.table, column: location.column },
  );
}

/**
 * @param {CiphertextSample[]} samples 密文样例
 * @param {number} index 优先展示的样例下标
 * @returns {PlatformError}
 */
function invalidKeyError(samples, index) {
  const location = firstLocation(samples, index);
  return new PlatformError(
    'SECRET_KEY_INVALID',
    `secret.key 长度异常（应为 32 字节；表 ${location.table}，列 ${location.column}）；${RECOVERY_GUIDANCE}`,
    { table: location.table, column: location.column },
  );
}

/**
 * @param {CiphertextSample} sample 解密失败的密文样例
 * @returns {PlatformError}
 */
function mismatchKeyError(sample) {
  return new PlatformError(
    'SECRET_KEY_MISMATCH',
    `secret.key 与数据库密文不匹配（表 ${sample.table}，列 ${sample.column}）；${RECOVERY_GUIDANCE}`,
    { table: sample.table, column: sample.column },
  );
}

/**
 * 用显式 key 校验数据库密文样例；无密文时返回 { checked: false }。
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {Buffer} key 32 字节密钥
 * @param {CiphertextSample[]} [samples] 密文样例（缺省时现场枚举）
 * @returns {{ checked: boolean, locations: number, samples: number }}
 */
export function assertKeyBufferMatchesDatabase(db, key, samples = collectCiphertextSamples(db)) {
  if (!samples.length) return { checked: false, locations: 0, samples: 0 };
  for (const sample of samples) {
    for (const value of sample.values) {
      if (decryptCiphertext(key, value) === null) throw mismatchKeyError(sample);
    }
  }
  return {
    checked: true,
    locations: samples.length,
    samples: samples.reduce((total, sample) => total + sample.values.length, 0),
  };
}

/**
 * 初始化/恢复前的 fail-fast：
 * - 无密文：允许无 key（不生成 key）；
 * - 有密文：缺 key / 长度非 32 / 样例解密失败均抛 PlatformError（库不修改）。
 * @param {{ db: NodeSqliteDatabase, keyPath: string }} params 打开的库与 secret.key 路径
 * @returns {{ checked: boolean, locations: number, samples: number }}
 */
export function assertSecretKeyMatchesDatabase({ db, keyPath }) {
  const samples = collectCiphertextSamples(db);
  if (!samples.length) return { checked: false, locations: 0, samples: 0 };
  let state;
  try {
    state = inspectSecretKeyFile(keyPath);
  } catch (err) {
    if (err instanceof PlatformError && err.code === 'SECRET_KEY_UNREADABLE') {
      throw missingKeyError(samples, 0);
    }
    throw err;
  }
  if (!state.present) throw missingKeyError(samples, 0);
  if (!state.valid) throw invalidKeyError(samples, 0);
  return assertKeyBufferMatchesDatabase(db, state.key, samples);
}

/**
 * 显式生成 secret.key（0600）。不覆盖已有有效 key；已有异常长度 key 时拒绝。
 * 初始化路径不得调用本函数：空库无 key 必须保持无 key。
 * @param {string} keyPath secret.key 绝对路径
 * @returns {Buffer} 32 字节密钥
 */
export function generateSecretKey(keyPath) {
  const state = inspectSecretKeyFile(keyPath);
  if (state.present) {
    if (!state.valid) throw invalidKeyError([], 0);
    return state.key;
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(keyPath, 0o600);
  return key;
}
