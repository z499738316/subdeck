/*
 * 3.0 平台层稳定错误类型。
 *
 * 约束（B2-AC-02/04/05）：message 面向用户/CLI，只允许稳定错误码与表/列/版本名，
 * 不得带绝对路径、SQL 原文、密钥、密文/明文或数据值；诊断细节放 cause，由测试专用。
 */
export type PlatformErrorOptions = {
  cause?: unknown;
  table?: string;
  column?: string;
  version?: string;
  detail?: unknown;
};

export class PlatformError extends Error {
  declare code: string;
  declare table?: string;
  declare column?: string;
  declare version?: string;
  declare detail?: unknown;

  constructor(
    code: string,
    message: string,
    { cause, table, column, version, detail }: PlatformErrorOptions = {},
  ) {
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
  declare code: string;

  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
    this.code = 'USAGE_ERROR';
  }
}
