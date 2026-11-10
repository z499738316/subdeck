import { z } from 'zod';

export const trimmedRequired = (label: string, max: number) =>
  z.string().trim().min(1, `请输入${label}`).max(max, `${label}最多 ${max} 个字符`);

export const optionalText = (max: number, label: string) =>
  z.string().trim().max(max, `${label}最多 ${max} 个字符`).optional().default('');

export const slugField = z
  .string()
  .trim()
  .min(1, '请输入 slug')
  .max(56, 'slug 最多 56 个字符')
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'slug 只能包含小写字母、数字和连字符');

export const optionalSlugField = z
  .string()
  .trim()
  .max(56, 'slug 最多 56 个字符')
  .regex(/^[a-z0-9-]*$/, 'slug 只能包含小写字母、数字和连字符')
  .optional()
  .default('');

export const accessKeyField = z
  .string()
  .min(6, '访问密钥至少 6 个字符')
  .max(128, '访问密钥最多 128 个字符');

export const passwordField = z.string().min(6, '密码至少 6 个字符').max(128, '密码最多 128 个字符');

export const usernameField = z
  .string()
  .trim()
  .min(3, '账号至少 3 个字符')
  .max(32, '账号最多 32 个字符')
  .regex(/^\S+$/, '账号不能包含空格');

export const httpUrl = z
  .string()
  .trim()
  .max(2048, 'URL 最多 2048 个字符')
  .refine((value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, '请输入有效的 http(s) URL');

export const requiredHttpUrl = z
  .string()
  .trim()
  .min(1, '请输入 URL')
  .max(2048, 'URL 最多 2048 个字符')
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      );
    } catch {
      return false;
    }
  }, '请输入不含账号密码的 http(s) URL');

export function optionalEnum<T extends string>(values: readonly [T, ...T[]]) {
  return z
    .union([z.literal(''), z.enum(values)])
    .optional()
    .default('');
}
