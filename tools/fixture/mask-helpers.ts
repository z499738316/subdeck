// 脱敏处理器的共享小工具：只关心“列 -> 新值 + 动作”，不直接写库。
import { sha256Hex } from './crypto.ts';
import { mapName, mapSecret } from './deterministic.ts';

export type MaskOutput = { set: Record<string, unknown>; actions: Record<string, string> };

export type MaskHelperContext = {
  bumpClass(name: string): void;
  encrypt(plain: unknown): string;
  consistency: { mapKnownName(value: unknown, seed?: string): string };
};

type Row = Record<string, unknown>;
type Ctx = MaskHelperContext;
type Out = MaskOutput;

export function setColumn(row: Row, out: Out, column: string, value: unknown, action: string) {
  if (Object.is(value, row[column])) return;
  out.set[column] = value;
  out.actions[column] = action;
}

export function newOutput(): Out {
  return { set: {}, actions: {} };
}

export function syntheticPlaintext(kind: string, seed: string): string {
  return `fixture-${kind}-${sha256Hex(seed).slice(0, 20)}`;
}

export function encryptSynthetic(ctx: Ctx, kind: string, seed: string): string {
  ctx.bumpClass('v1_ciphertext');
  return ctx.encrypt(syntheticPlaintext(kind, seed));
}

export function setEncrypted(
  row: Row,
  out: Out,
  ctx: Ctx,
  column: string,
  kind: string,
  seed: string,
) {
  const value = String(row[column] ?? '');
  if (!value) return;
  setColumn(row, out, column, encryptSynthetic(ctx, kind, seed), 'E');
}

export function parseJson(value: unknown): unknown {
  try {
    return JSON.parse(String(value ?? ''));
  } catch {
    return null;
  }
}

export function mapNameColumn(row: Row, out: Out, column: string, seed: string, ctx: Ctx) {
  const value = String(row[column] ?? '');
  if (!value) return;
  ctx.bumpClass('name');
  setColumn(row, out, column, mapName(seed, value.length), 'M');
}

export function mapKnownNameColumn(row: Row, out: Out, column: string, seed: string, ctx: Ctx) {
  const value = String(row[column] ?? '');
  if (!value) return;
  ctx.bumpClass('name');
  setColumn(row, out, column, ctx.consistency.mapKnownName(value, seed), 'M');
}

export function secretToken(seed: string): string {
  return mapSecret(seed, 'token');
}

export function sha256HexSeed(seed: string): string {
  return sha256Hex(seed);
}
