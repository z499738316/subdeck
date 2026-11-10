import type { JsonObject } from '@/lib/api-types';

export function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

export function record(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

export function records(value: unknown): JsonObject[] {
  return Array.isArray(value)
    ? (value.filter(
        (item) => item && typeof item === 'object' && !Array.isArray(item),
      ) as JsonObject[])
    : [];
}

export function optNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function optText(value: unknown): string | undefined {
  const parsed = text(value);
  return parsed || undefined;
}
