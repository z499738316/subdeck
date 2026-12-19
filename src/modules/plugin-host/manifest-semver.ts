/* L2 manifest 版本与兼容性约束解析（semver 库 + 严格 x.y.z 白名单口径 + zod 兼容性字段校验）。 */
import { compare, satisfies, valid } from 'semver';
import { z } from 'zod';
import { fieldError } from './errors.js';
import type { FieldError } from './errors.js';
import { VERSION_PATTERN } from './manifest-common.js';

export function parseSemver(value: unknown): [number, number, number] | null {
  if (typeof value !== 'string' || !VERSION_PATTERN.test(value)) return null;
  let normalized: string | null;
  try {
    normalized = valid(value);
  } catch {
    return null;
  }
  if (!normalized || normalized !== value) return null;
  const parts = normalized.split('.').map(Number);
  if (parts.length !== 3 || parts.some((item) => !Number.isSafeInteger(item) || item < 0)) {
    return null;
  }
  return [parts[0], parts[1], parts[2]];
}

export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left) || [0, 0, 0];
  const b = parseSemver(right) || [0, 0, 0];
  const result = compare(a.join('.'), b.join('.'));
  return result > 0 ? 1 : result < 0 ? -1 : 0;
}

export function isVersionHigher(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

export function parseConstraintToken(
  token: string,
): { op: string; version: [number, number, number] } | null {
  const match = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(token);
  if (!match) return null;
  const version = parseSemver(match[2]);
  if (!version) return null;
  return { op: match[1] || '=', version };
}

function constraintTokens(constraint: string): string[] {
  return constraint.trim().split(/\s+/).filter(Boolean);
}

export function parseConstrainTokens(constraint: string): boolean {
  const tokens = constraintTokens(constraint);
  if (!tokens.length || tokens.length > 4) return false;
  return tokens.every((token) => parseConstraintToken(token) !== null);
}

export function matchesCompatibility(constraint: string, currentVersion: string): boolean {
  if (!parseSemver(currentVersion)) return false;
  const tokens = constraintTokens(constraint);
  if (!tokens.length || tokens.length > 4) return false;
  const ranges: string[] = [];
  for (const token of tokens) {
    const parsed = parseConstraintToken(token);
    if (!parsed) return false;
    ranges.push(`${parsed.op}${parsed.version.join('.')}`);
  }
  try {
    return satisfies(currentVersion, ranges.join(' '));
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compatSchema(currentVersion: string) {
  return z
    .object(
      {
        compatibility: z.unknown().superRefine((value, ctx) => {
          if (!isRecord(value)) {
            ctx.addIssue({
              code: 'custom',
              path: [],
              message: 'compatibility.subdeck 必须为字符串',
            });
            return;
          }
          for (const key of Object.keys(value)) {
            if (key !== 'subdeck') {
              ctx.addIssue({ code: 'custom', path: [key], message: '不支持的字段' });
            }
          }
          const constraint = value.subdeck;
          if (typeof constraint !== 'string') {
            ctx.addIssue({
              code: 'custom',
              path: [],
              message: 'compatibility.subdeck 必须为字符串',
            });
            return;
          }
          if (!constraint.trim() || constraint.length > 100 || !parseConstrainTokens(constraint)) {
            ctx.addIssue({ code: 'custom', path: ['subdeck'], message: '兼容性约束格式无效' });
          } else if (!matchesCompatibility(constraint, currentVersion)) {
            ctx.addIssue({ code: 'custom', path: ['subdeck'], message: '当前 Subdeck 版本不兼容' });
          }
        }),
        dataVersion: z
          .number({ error: 'dataVersion 必须是 ≥1 的整数' })
          .refine((value) => Number.isInteger(value) && value >= 1, 'dataVersion 必须是 ≥1 的整数')
          .optional(),
        configReload: z
          .enum(['restart', 'live'], { error: 'configReload 需为 restart 或 live' })
          .optional(),
      },
      { error: 'plugin.json 必须是对象' },
    )
    .passthrough();
}

export function parseCompatAndMeta(
  raw: Record<string, unknown>,
  currentVersion: string,
  errors: FieldError[],
): {
  compatibility: { subdeck: string } | undefined;
  dataVersion: number;
  configReload: 'restart' | 'live';
} {
  const result = compatSchema(currentVersion).safeParse(raw);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const path = issue.path.length ? `manifest.${issue.path.join('.')}` : 'manifest';
      errors.push(fieldError(path, issue.message));
    }
  }
  const data: { dataVersion?: number; configReload?: string } = result.success
    ? (result.data as { dataVersion?: number; configReload?: string })
    : {};
  const compatibility =
    result.success && isRecord(raw.compatibility) && typeof raw.compatibility.subdeck === 'string'
      ? { subdeck: raw.compatibility.subdeck }
      : undefined;
  const dataVersion =
    typeof data.dataVersion === 'number' &&
    Number.isInteger(data.dataVersion) &&
    data.dataVersion >= 1
      ? data.dataVersion
      : 1;
  const configReload: 'restart' | 'live' = data.configReload === 'live' ? 'live' : 'restart';
  return { compatibility, dataVersion, configReload };
}
