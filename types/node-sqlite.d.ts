/*
 * 本地类型补丁：Node 运行期 `node:sqlite` 导出 `Database`（与 `DatabaseSync` 是同一个类，
 * `Database === DatabaseSync` 为 true），但 `@types/node@26.6.7` 的 sqlite.d.ts 只声明了
 * `DatabaseSync`，导致 `import { Database } from 'node:sqlite'` 报 TS2305。
 *
 * 维护口径（必读，口径同步登记在 docs/coding-standards.md §24.1）：
 * - 只补运行期实际使用且上游缺失的成员：当前仅 `Database`，等价于上游 `DatabaseSync`；
 *   构造与 `exec`/`prepare()->all/get/run`/`close` 等方法全部复用上游声明，不复制签名。
 * - 不得用 `any` 或 TS 压制指令（nocheck/ignore/expect-error）扩展本文件。
 * - 复核条件：Node 或 `@types/node` 升级后必须复核（运行期确认 `Database === DatabaseSync`
 *   且平台调用形状可用，再跑 `npm run typecheck:backend` 与契约测试）。
 *   复核基线：Node v26.13.0、@types/node 26.6.7。
 * - 移除条件：上游 `@types/node` 一旦声明 `Database`，删除本文件并从 `tsconfig.backend.json`
 *   的 include 移除；契约测试与 `npm run typecheck:backend` 会验证缺口仍被补齐。
 * - 纯类型声明，不改变运行期 import（仍是 `import { Database } from 'node:sqlite'`）。
 * - JSDoc 侧另提供三个全局类型别名（仅类型，不是运行期导出）：`NodeSqliteDatabase`
 *   （`Database` 实例）、`NodeSqliteOutputValue`（SQL 结果值联合）与 `NodeFsDirent`
 *   （`fs.Dirent`），供 `src/platform` 的 JSDoc 引用，避免业务注释里出现 `import(...)`
 *   写法被导入图扫描误判为动态 import。
 */
declare module 'node:sqlite' {
  export { DatabaseSync as Database };
}

declare type NodeSqliteDatabase = import('node:sqlite').Database;
declare type NodeSqliteOutputValue = import('node:sqlite').SQLOutputValue;
declare type NodeFsDirent = import('node:fs').Dirent;
