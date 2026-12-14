/* 流式/非流式共用的一次性 usage 上报：中断且无观测 usage 时按入站估算一次。 */
import { reportUsage } from './metrics.js';

/** 上报指标的最小结构：与 reportUsage 的 metrics 参数保持一致（不新增导出类型）。 */
type UsageMetrics = NonNullable<Parameters<typeof reportUsage>[1]>;

interface ReportOnceOptions {
  /** 调用方传入但本函数不读取的响应/流标记（保持既有调用形状）。 */
  res?: unknown;
  stream?: unknown;
  metrics: UsageMetrics;
  estimate: () => number;
  onUsage?: unknown;
  model?: unknown;
  upstreamModel?: unknown;
}

export function createReportOnce({
  metrics,
  estimate,
  onUsage,
  model,
  upstreamModel,
}: ReportOnceOptions) {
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
