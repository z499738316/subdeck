/**
 * 错误类型门面（S6-6b-3）：HttpError 类定义整迁 src/infra/errors.js（单副本）。
 * 本文件只做 re-export，166 个既有 importer 路径与 instanceof 语义不变。
 */
export { HttpError } from './infra/errors.js';
