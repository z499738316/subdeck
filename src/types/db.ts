/*
 * 数据库行类型骨架：归属 docs/schema-3.0.md 与 src/platform/**；
 * 批次 1 起随 platform 迁移填充，禁止 any 与列名猜测。
 * 本文件只允许类型声明，不得有运行期 import 或副作用。
 */
import type { Database, SQLOutputValue } from 'node:sqlite';

export type DbRowId = number;

export type DbIsoTimestamp = string;

export type DbJsonText = string;

/** 平台统一使用的 node:sqlite 连接类型（运行期仍是 Database 实例）。 */
export type PlatformDatabase = Database;

/** SQLite 结果值联合（NULL/NUMBER/BIGINT/TEXT/BLOB）。 */
export type SqlValue = SQLOutputValue;

/** 单行查询结果；列名到 SQL 值的映射。 */
export type SqlRow = Record<string, SQLOutputValue>;

/** 已应用/待应用的迁移条目（runner 对外只暴露 version/name）。 */
export type MigrationEntry = { version: string; name: string };
