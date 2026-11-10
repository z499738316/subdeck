import { z } from 'zod';

export const passwordSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, '账号需为 3–32 个字符')
      .max(32, '账号需为 3–32 个字符')
      .refine((value) => !/\s/.test(value), '账号不能包含空格'),
    currentPassword: z.string().min(1, '请输入当前密码'),
    newPassword: z.string(),
    confirmPassword: z.string(),
    revokeAck: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const issue = (field: keyof typeof values, message: string) =>
      ctx.addIssue({ code: 'custom', path: [field], message });
    if (values.newPassword && values.newPassword.length < 6) {
      issue('newPassword', '新密码至少需要 6 个字符');
    }
    if (values.newPassword !== values.confirmPassword) {
      issue('confirmPassword', '两次输入的新密码不一致');
    }
    if (values.newPassword && !values.revokeAck) {
      issue('revokeAck', '请确认所有会话将立即失效');
    }
  });

export type PasswordValues = z.infer<typeof passwordSchema>;
