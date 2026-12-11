/* 错误类型：底层使用 @fastify/error，保留既有 HttpError(status, message, extra) 签名。 */
import createError from '@fastify/error';

const BaseHttpError = createError('HTTP_ERROR', '%s', 500);

/** HttpError 的 extra 字段在 http/fastify/errors.ts 的模块增强里声明可读键（纯类型层）。 */
interface HttpErrorExtra {
  [key: string]: unknown;
}

export class HttpError extends BaseHttpError {
  declare status: number;

  constructor(status: number, message: string, extra: HttpErrorExtra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}
