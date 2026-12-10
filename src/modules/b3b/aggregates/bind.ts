/* B3b 小型 repo 绑定器：把 (ctx, ...args) 顶层函数绑定到实例上下文。 */
type RepositoryFunction = (ctx: unknown, ...args: unknown[]) => unknown;

export type BoundRepository<F> = {
  [K in keyof F]: F[K] extends (ctx: unknown, ...args: infer A) => infer R
    ? (...args: A) => R
    : never;
};

export function bindRepo<F extends Record<string, RepositoryFunction>>(
  ctx: unknown,
  functions: F,
): BoundRepository<F> {
  const bound: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [name, fn] of Object.entries(functions)) {
    bound[name] = (...args) => fn(ctx, ...args);
  }
  // 边界：绑定器只按同一键把 (ctx, ...args) 擦除为首参已注入的调用形态；
  // 运行期对象与 base 一致，断言仅补齐映射后的函数签名。
  return bound as BoundRepository<F>;
}
