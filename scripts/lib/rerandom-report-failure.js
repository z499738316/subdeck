import { cleanupFailedReportFiles, retainedReportArtifacts } from './rerandom-report-files.js';

/**
 * --report 失败 all-or-nothing 收尾：数据库未迁移，清理本进程报告产物并提示重跑
 * --report。清理不彻底时列出实际保留文件；绝不提示 --recover。
 */
export function reportCompletionError(err, files) {
  const reason = err?.cause?.message || err?.message || String(err);
  const cleaned = files ? cleanupFailedReportFiles(files, { mode: 'report' }) : true;
  const detail = cleaned ? '' : `。${retainedReportArtifacts(files)}`;
  const error = new Error(
    `报告未完成，${cleaned ? '已清理本次产物' : '部分产物未能清理'}；数据库未迁移，请重跑 --report${detail}（${reason}）`,
    { cause: err },
  );
  error.code = err?.code || 'REPORT_NOT_COMPLETED';
  error.phase = err?.phase;
  return error;
}
