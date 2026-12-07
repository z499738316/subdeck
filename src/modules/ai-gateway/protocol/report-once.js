/* 流式/非流式共用的一次性 usage 上报：中断且无观测 usage 时按入站估算一次。 */
import { reportUsage } from './metrics.js';

export function createReportOnce({ metrics, estimate, onUsage, model, upstreamModel }) {
  let reported = false;
  return () => {
    if (reported) return;
    reported = true;
    // 流式中断或上游未返回 usage：按入站请求体估算一次，只用于配额/统计。
    if (metrics.inputTokens === 0 && metrics.outputTokens === 0) {
      try {
        // 只供配额入账；不写 input_tokens 列，避免虚增统计总量。
        metrics.quotaTokens = estimate();
      } catch {
        /* 估算失败保持 0 */
      }
    }
    reportUsage(onUsage, metrics, { model, upstreamModel });
  };
}
