import { z } from 'zod';

const integerRange = (min: number, max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `请输入${label}`)
    .refine(
      (value) => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max,
      `${label}需为 ${min}–${max} 的整数`,
    );

export const retentionSchema = z.object({
  count: integerRange(10, 200, '保留版本数'),
  days: integerRange(30, 365, '保留天数'),
});

export type RetentionValues = z.infer<typeof retentionSchema>;

export const RETENTION_DEFAULTS = { count: 50, days: 180 } as const;

export interface RetentionSavedState {
  count: number;
  days: number;
}

export function isLowerRetention(next: RetentionSavedState, current: RetentionSavedState): boolean {
  return next.count < current.count || next.days < current.days;
}
