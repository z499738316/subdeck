// family_services / family_service_checks 的脱敏。
import { sanitizeHost } from './deterministic.ts';
import type { MaskOutput } from './mask-helpers.ts';
import { mapNameColumn, newOutput, setColumn } from './mask-helpers.ts';

export interface FamilyMaskContext {
  consistency: { mapKnownName(value: unknown, seed?: string): string };
  bumpClass(name: string): void;
  encrypt(plain: unknown): string;
}

function syntheticFamilyUrl(host: unknown): string {
  const target = host || 'service.example.test';
  return `https://${target}/fixture`;
}

export function maskFamilyService(
  row: Record<string, unknown>,
  ctx: FamilyMaskContext,
): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `family-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'group_name', `family-group:${row.id}`, ctx);
  let host = String(row.url_host ?? '');
  if (host) {
    ctx.bumpClass('host');
    host = sanitizeHost(host, `family-host:${row.id}`);
  }
  const plainUrl = syntheticFamilyUrl(host);
  if (row.url_cipher) {
    ctx.bumpClass('v1_ciphertext');
    setColumn(row, out, 'url_cipher', ctx.encrypt(plainUrl), 'E');
  }
  if (row.url_host && host !== row.url_host) setColumn(row, out, 'url_host', host, 'M');
  return out;
}

export function maskFamilyServiceCheck(): MaskOutput {
  return newOutput();
}
