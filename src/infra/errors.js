/* 错误类型（S6-6b-3 自 src/errors.js 整迁，类定义唯一副本）。 */
export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}
