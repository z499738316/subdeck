import type { api } from '@/lib/api';

/** 保存资源接口的响应类型（供保存流程复用）。 */
export type SaveResponse = Awaited<ReturnType<typeof api.updateResource>>;
