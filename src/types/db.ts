/*
 * 数据库行类型骨架：归属 docs/schema-3.0.md 与 src/platform/**；
 * 批次 1 起随 platform 迁移填充，禁止 any 与列名猜测。
 * 本文件只允许类型声明，不得有运行期 import 或副作用。
 */
export type DbRowId = number;

export type DbIsoTimestamp = string;

export type DbJsonText = string;
