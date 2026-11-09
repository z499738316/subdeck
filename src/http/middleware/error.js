import { HttpError } from '../../errors.js';
import { sendError } from '../response.js';

const INTERNAL_ERROR_MESSAGE = '服务器内部错误';

function describeError(error) {
  if (error instanceof Error) {
    return { message: error.message, stack: error.stack ?? '' };
  }
  return { message: String(error), stack: '' };
}

function resolveRequestId(req) {
  return req?.requestId || req?.headers?.['x-request-id'] || '';
}

function logUnknownError(error, req, logger, moduleName) {
  if (!logger) return;
  const requestId = resolveRequestId(req);
  const target =
    typeof logger.child === 'function' ? logger.child({ requestId, module: moduleName }) : logger;
  const details = describeError(error);
  target.error(details.message, {
    method: req?.method ?? '',
    path: req?.url ?? '',
    message: details.message,
    stack: details.stack,
  });
}

export function withErrorHandler(handler, { logger = null, module = 'http' } = {}) {
  if (typeof handler !== 'function') {
    throw new TypeError('handler 必须是函数');
  }

  return async function errorHandledHandler(req, res, ...rest) {
    try {
      return await handler(req, res, ...rest);
    } catch (error) {
      // 响应已开始写出时无法再改状态码，只能记录诊断并让连接自行结束。
      if (res.headersSent) {
        if (!(error instanceof HttpError)) logUnknownError(error, req, logger, module);
        return undefined;
      }
      if (error instanceof HttpError) {
        sendError(res, error.status, error.message, error.extra || {});
        return undefined;
      }
      logUnknownError(error, req, logger, module);
      sendError(res, 500, INTERNAL_ERROR_MESSAGE);
      return undefined;
    }
  };
}
