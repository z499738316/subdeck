/*
 * 3.0 平台层稳定错误类型。
 *
 * 约束（B2-AC-02/04/05）：message 面向用户/CLI，只允许稳定错误码与表/列/版本名，
 * 不得带绝对路径、SQL 原文、密钥、密文/明文或数据值；诊断细节放 cause，由测试专用。
 */
export class PlatformError extends Error {
  constructor(code, message, { cause, table, column, version, detail } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PlatformError';
    this.code = code;
    if (table !== undefined) this.table = table;
    if (column !== undefined) this.column = column;
    if (version !== undefined) this.version = version;
    if (detail !== undefined) this.detail = detail;
  }
}

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.code = 'USAGE_ERROR';
  }
}
