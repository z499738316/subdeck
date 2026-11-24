/**
 * MCP 域私有共享项（S6-3）：时间戳与输入错误包装。
 *
 * 仅被 core/ 内的 CRUD/缓存/工具开关使用；不进入公共导出面，不由根门面注入。
 */
import { HttpError } from '../../../errors.js';

export function nowIso() {
  return new Date().toISOString();
}

export function failInput(result) {
  if (!result.errors.length) return;
  throw new HttpError(400, result.errors[0], {
    code: 'invalid_config',
    errors: result.errors,
    errorDetails: result.errorDetails,
    field: result.errorDetails[0]?.field,
  });
}
