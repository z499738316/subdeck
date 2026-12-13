/*
 * AI 工具数据 seam 解析。
 *
 * 只接受 3.0 组合根显式注入的 data（ctx.data）；未注入即 fail-closed，
 * 不再懒加载旧 service/旧数据模块，也不打开旧 DB。生产组合根始终注入；
 * 单 handler 测试必须自行注入最小 data。
 */

/** 工具数据 seam 视图：只声明本模块读取的两个可选能力，运行期原对象透传。 */
type ToolDataSeam = {
  resourceSlugTaken?: (slug: string) => unknown;
  assertSubmittedResourceSlug?: (slug: string) => unknown;
};

type ToolDataContext = { data?: ToolDataSeam | null } | null | undefined;

/** handler 统一从这里取数据能力；ctx.data 必须由调用方注入。 */
export function resolveToolData(ctx: ToolDataContext): ToolDataSeam {
  const injected = ctx?.data;
  if (injected) return injected;
  throw new Error('AI 工具数据未注入：3.0 组合根必须提供 data seam');
}

/**
 * 随机 slug 的命名空间占用判断。
 *
 * 优先用可选的 resourceSlugTaken；未提供时退回 assertSubmittedResourceSlug
 * （409 = 已占用），这样组合根只实现冻结字段也能得到同样的去重语义。
 */
export function isResourceSlugTaken(data: ToolDataSeam | null, slug: string): boolean {
  if (typeof data?.resourceSlugTaken === 'function') return Boolean(data.resourceSlugTaken(slug));
  // 边界：data 为空或缺少该能力时与 base 相同，运行期在这里抛 TypeError；
  // 只按已注入 seam 的调用路径使用，故以必需方法视图调用。
  const seam = data as { assertSubmittedResourceSlug: (value: string) => unknown };
  try {
    seam.assertSubmittedResourceSlug(slug);
    return false;
  } catch (err) {
    // 异常对象边界：catch 变量按 unknown 收窄，只读取既有 status 判定字段。
    if ((err as { status?: unknown })?.status === 409) return true;
    throw err;
  }
}
