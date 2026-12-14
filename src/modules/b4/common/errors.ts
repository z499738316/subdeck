import { HttpError } from '../../../infra/errors.js';

/* B4 通用错误构造：统一 3.0 管理面 code/fieldErrors 口径。 */

export function notFound(message: string): HttpError {
  return new HttpError(404, message, { code: 'not_found' });
}

export function conflict(message: string): HttpError {
  return new HttpError(409, message, { code: 'conflict' });
}

export function validationFailed(
  message: string,
  path = 'body',
  detail: string = message,
): HttpError {
  return new HttpError(422, message, {
    code: 'validation_failed',
    fieldErrors: [{ path, message: String(detail).slice(0, 200) }],
  });
}

export function unavailable(message = '服务不可用'): HttpError {
  return new HttpError(503, message, { code: 'unavailable' });
}

/** secret.key 缺失/不匹配：管理面固定 503；report 侧自行映射为旧 503 文案。 */
export function secretUnavailable(): HttpError {
  return unavailable();
}
