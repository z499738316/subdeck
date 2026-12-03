// 脱敏处理器的共享小工具：只关心“列 -> 新值 + 动作”，不直接写库。
import { sha256Hex } from './crypto.mjs';
import { mapName, mapSecret } from './deterministic.mjs';

export function setColumn(row, out, column, value, action) {
  if (Object.is(value, row[column])) return;
  out.set[column] = value;
  out.actions[column] = action;
}

export function newOutput() {
  return { set: {}, actions: {} };
}

export function syntheticPlaintext(kind, seed) {
  return `fixture-${kind}-${sha256Hex(seed).slice(0, 20)}`;
}

export function encryptSynthetic(ctx, kind, seed) {
  ctx.bumpClass('v1_ciphertext');
  return ctx.encrypt(syntheticPlaintext(kind, seed));
}

export function setEncrypted(row, out, ctx, column, kind, seed) {
  const value = String(row[column] ?? '');
  if (!value) return;
  setColumn(row, out, column, encryptSynthetic(ctx, kind, seed), 'E');
}

export function parseJson(value) {
  try {
    return JSON.parse(String(value ?? ''));
  } catch {
    return null;
  }
}

export function mapNameColumn(row, out, column, seed, ctx) {
  const value = String(row[column] ?? '');
  if (!value) return;
  ctx.bumpClass('name');
  setColumn(row, out, column, mapName(seed, value.length), 'M');
}

export function mapKnownNameColumn(row, out, column, seed, ctx) {
  const value = String(row[column] ?? '');
  if (!value) return;
  ctx.bumpClass('name');
  setColumn(row, out, column, ctx.consistency.mapKnownName(value, seed), 'M');
}

export function secretToken(seed) {
  return mapSecret(seed, 'token');
}

export function sha256HexSeed(seed) {
  return sha256Hex(seed);
}
