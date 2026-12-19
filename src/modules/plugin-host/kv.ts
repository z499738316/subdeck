/* L2 插件 KV：宿主在 plugins-data/<id>/kv.json 原子读写，键/值/总量限额与命名空间隔离。 */
import fs from 'node:fs';
import path from 'node:path';
import { pluginError } from './errors.js';
import { dataRoot, ensurePrivateDir, readFileNoFollow, writeFileAtomicNoFollow } from './paths.js';
import { KV_MAX_KEYS, KV_MAX_TOTAL_BYTES, KV_MAX_VALUE_BYTES } from './types.js';

const KEY_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;

type KvMap = Record<string, unknown>;

function kvPath(dataDir: string, pluginId: string): string {
  return path.join(dataRoot(dataDir, pluginId), 'kv.json');
}

function loadKv(dataDir: string, pluginId: string): KvMap {
  const file = kvPath(dataDir, pluginId);
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw pluginError('invalid_params', { message: '存储文件异常' });
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') return {};
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
  }
  try {
    const text = readFileNoFollow(file, 2 * 1024 * 1024).toString('utf8');
    if (!text) return {};
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as KvMap;
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') return {};
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    throw pluginError('invalid_params', { message: '存储文件无法读取' });
  }
}

function saveKv(dataDir: string, pluginId: string, values: KvMap): void {
  const root = dataRoot(dataDir, pluginId);
  ensurePrivateDir(root);
  const bytes = Buffer.from(JSON.stringify(values), 'utf8');
  if (bytes.length > KV_MAX_TOTAL_BYTES) {
    throw pluginError('invalid_params', { message: '存储总量超过 1 MiB 上限' });
  }
  writeFileAtomicNoFollow(root, kvPath(dataDir, pluginId), bytes, 0o600);
}

function validateKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    throw pluginError('invalid_params', { message: '存储键格式无效' });
  }
  return key;
}

function jsonBytes(value: unknown): number {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    throw pluginError('invalid_params', { message: '存储值必须可 JSON 序列化' });
  }
  if (text === undefined)
    throw pluginError('invalid_params', { message: '存储值必须可 JSON 序列化' });
  return Buffer.byteLength(text, 'utf8');
}

export function kvGet(dataDir: string, pluginId: string, key: unknown): unknown {
  const safeKey = validateKey(key);
  const values = loadKv(dataDir, pluginId);
  return Object.hasOwn(values, safeKey) ? values[safeKey] : null;
}

export function kvSet(dataDir: string, pluginId: string, key: unknown, value: unknown): void {
  const safeKey = validateKey(key);
  const size = jsonBytes(value);
  if (size > KV_MAX_VALUE_BYTES) {
    throw pluginError('invalid_params', { message: '存储值超过 64 KiB 上限' });
  }
  const values = loadKv(dataDir, pluginId);
  const isNew = !Object.hasOwn(values, safeKey);
  if (isNew && Object.keys(values).length >= KV_MAX_KEYS) {
    throw pluginError('invalid_params', { message: '存储键数量超过 1000 上限' });
  }
  values[safeKey] = value;
  saveKv(dataDir, pluginId, values);
}

export function kvDelete(dataDir: string, pluginId: string, key: unknown): boolean {
  const safeKey = validateKey(key);
  const values = loadKv(dataDir, pluginId);
  if (!Object.hasOwn(values, safeKey)) return false;
  delete values[safeKey];
  saveKv(dataDir, pluginId, values);
  return true;
}

export function kvList(dataDir: string, pluginId: string, prefix?: unknown): string[] {
  if (prefix !== undefined && (typeof prefix !== 'string' || prefix.length > 128)) {
    throw pluginError('invalid_params', { message: '存储前缀格式无效' });
  }
  const values = loadKv(dataDir, pluginId);
  const keys = Object.keys(values).sort();
  return typeof prefix === 'string' && prefix ? keys.filter((key) => key.startsWith(prefix)) : keys;
}
