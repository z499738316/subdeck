import { z } from 'zod';

export const filingSchema = z.object({
  icpNumber: z.string().max(64, 'ICP 备案号不能超过 64 个字符'),
  policeNumber: z.string().max(64, '公安备案号不能超过 64 个字符'),
});

export type FilingValues = z.infer<typeof filingSchema>;
