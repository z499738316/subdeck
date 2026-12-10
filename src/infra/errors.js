/* 错误类型：底层使用 @fastify/error，保留既有 HttpError(status, message, extra) 签名。 */
import createError from '@fastify/error';

const BaseHttpError = createError('HTTP_ERROR', '%s', 500);

export class HttpError extends BaseHttpError {
  /**
   * @param {number} status
   * @param {string} message
   * @param {object} [extra]
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}
