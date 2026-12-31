/*
 * AI 预算管家只读工具固定文案与阈值常量（Phase 4 批 4，F8）：
 * - 阈值 / 门槛 / 条数上限全部为模块级冻结常量，任何入参、请求头、query 或环境变量
 *   都不得覆盖（不读环境变量与请求头）；
 * - 错误、建议、异常类别、notes 全为封闭固定文案；
 * - 键名 / 文案避开三层复扫词表与信封保留键。
 */
export const BUDGET_TIMEZONE = 'Asia/Shanghai';

export const BUDGET_COST_NOTE = '估算值（定格），非账单；工作台用量未定价，不计入费用';
export const BUDGET_ROLE_USAGE_NOTE = '工作台用量未定价，不计入费用';

export const BUDGET_RECOMMENDATION_CODES = Object.freeze([
  'high_cost_concentration',
  'high_error_rate',
  'high_latency',
  'high_retry_rate',
  'budget_near_limit',
  'budget_exceeded',
  'budget_not_configured',
  'high_estimated_share',
] as const);
export type BudgetRecommendationCode = (typeof BUDGET_RECOMMENDATION_CODES)[number];

export const BUDGET_RECOMMENDATION_MESSAGES: Readonly<Record<BudgetRecommendationCode, string>> =
  Object.freeze({
    high_cost_concentration: '费用高度集中在少数模型或聚合，可评估把非关键流量降级到成本更低的目标',
    high_error_rate: '请求错误率偏高，建议先用诊断工具定位失败上游',
    high_latency: '响应延迟偏高，可评估路由到更快的候选目标',
    high_retry_rate: '重试或故障转移占比偏高，建议检查上游稳定性',
    budget_near_limit: '有预算接近上限，可提前调整限额或降低用量',
    budget_exceeded: '有预算达到上限，相关请求或运行会被拒绝',
    budget_not_configured: '有显著用量的聚合或角色未配置预算，建议配置以防止失控',
    high_estimated_share: '估算用量占比偏高，费用口径仅供参考',
  });

export const BUDGET_ANOMALY_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  request_spike: '请求数明显高于基线',
  token_spike: '用量明显高于基线',
  cost_spike: '估算费用明显高于基线',
  error_rate_spike: '错误率明显高于基线',
});

export const BUDGET_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  target_not_found: '目标对象不存在',
  target_kind_mismatch: '目标对象类型不符（需要「AI 网关」类聚合）',
  timeout: '查询超时',
  internal_error: '查询过程发生内部错误',
});

export const BUDGET_NOTES = Object.freeze({
  costEstimate: '费用为估算值（定格），非账单',
  workbenchUnpriced: '工作台用量未定价，不计入费用，也不占网关预算',
  trendNoZero: '趋势只列有数据的天，不补零',
  qualityLogs: '调用质量基于访问日志，受保留期约束',
  qualityNone: '窗口内无访问日志数据',
  emptyWindow: '窗口内无用量数据',
  recommendOnly: '建议仅供参考，不自动修改配置',
  filteredRoleEmpty: '按聚合过滤时不统计角色用量',
  modelBudget: '模型预算只保存不执行',
  roleBudgetDefault: '角色预算未配置即不限',
  anomalyReadonly: '只读探测，不自动通知、不生成提案',
  anomalyFixedThreshold: '阈值为固定值，不可通过入参调整',
  anomalyKeyDim: '密钥维度不单独列出',
  anomalyBaselineAbsorb: '基线为日均值，异常持续约一个窗口长度后会被基线吸收',
  anomalyLowFreq: '低频对象可能因基线很小而与绝对门槛比较后被报告，需结合数值判断',
  retentionPartial: '访问日志保留期不足，质量数据仅覆盖部分窗口',
  countersNoBaseline: '基线窗口内无用量数据，相关规则不做判定',
});

/** 异常探测阈值（服务端常量；调整须另立变更）。 */
export const BUDGET_ANOMALY_THRESHOLDS = Object.freeze({
  ratio: 3,
  minRequests: 300,
  minTokens: 1_000_000,
  minCost: 5,
  errorRateRatio: 2,
  minErrorRate: 20,
  minRequestsForErrorRate: 100,
  maxAnomalies: 20,
});

export const BUDGET_ANOMALY_RULE_NAMES = Object.freeze([
  'request_spike',
  'token_spike',
  'cost_spike',
  'error_rate_spike',
] as const);
export type BudgetAnomalyRule = (typeof BUDGET_ANOMALY_RULE_NAMES)[number];

export const BUDGET_ANOMALY_SCOPE_ORDER: Readonly<Record<string, number>> = Object.freeze({
  aggregate: 0,
  model: 1,
  workbench: 2,
});

/** 只读错误 / 文案表全集（测试断言所有 message / notes / 建议 / 异常文案 ∈ 表）。 */
export const BUDGET_READ_MESSAGE_TABLE: readonly string[] = Object.freeze([
  ...Object.values(BUDGET_ERROR_MESSAGES),
  ...Object.values(BUDGET_RECOMMENDATION_MESSAGES),
  ...Object.values(BUDGET_ANOMALY_MESSAGES),
  ...Object.values(BUDGET_NOTES),
  BUDGET_COST_NOTE,
  BUDGET_ROLE_USAGE_NOTE,
]);

export const BUDGET_MODELS_NOTE = '模型预算只保存不执行';

export const BUDGET_PERIOD_LABELS = Object.freeze({
  day: '日周期',
  month: '月周期',
});

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
