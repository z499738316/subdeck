import { z } from 'zod';

export const loginSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, '账号至少 3 个字符')
    .max(32, '账号最多 32 个字符')
    .regex(/^\S+$/, '账号不能包含空格'),
  password: z.string().min(1, '请输入密码'),
});

export const setupSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, '账号至少 3 个字符')
      .max(32, '账号最多 32 个字符')
      .regex(/^\S+$/, '账号不能包含空格'),
    password: z.string().min(6, '密码至少 6 个字符'),
    confirmPassword: z.string().min(6, '请再次输入密码'),
  })
  .refine((values) => values.password === values.confirmPassword, {
    path: ['confirmPassword'],
    message: '两次输入的密码不一致',
  });

export type LoginValues = z.infer<typeof loginSchema>;
export type SetupValues = z.infer<typeof setupSchema>;
