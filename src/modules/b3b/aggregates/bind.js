/* B3b 小型 repo 绑定器：把 (ctx, ...args) 顶层函数绑定到实例上下文。 */
export function bindRepo(ctx, functions) {
  const bound = {};
  for (const [name, fn] of Object.entries(functions)) {
    bound[name] = (...args) => fn(ctx, ...args);
  }
  return bound;
}
