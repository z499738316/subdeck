import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatBytes, formatDateTime, formatNumber } from '@/lib/format';
import { accessKindLabel } from './logs-labels';
import { accessKeyLabel, type AccessLog } from './log-model';
import { AttributionSection } from './attribution-detail';

const HANDLED_KEYS = new Set([
  'model',
  'modelName',
  'protocol',
  'request_type',
  'endpoint_type',
  'cache',
  'request_id',
  'upstream_request_id',
  'upstream_resource',
  'resource_id',
  'resource_slug',
  'access_key_id',
  'access_key_name',
  'access_key_mask',
  'accessKeyMask',
  'attribution',
  'error',
  'stream_error',
  'no_usage_from_upstream',
  'client_model',
  'mode',
  'priority',
  'weight',
  'target_type',
  'upstream_key_id',
  'upstream_key_name',
  'candidate_index',
  'upstream_attempts',
  'abort_stage',
  'abort_upstream_status',
  'abort_candidate_index',
  'abort_upstream_attempts',
  'cost',
  'cost_mode',
  'cost_tier',
  'cost_unknown',
  'cost_unbilled',
]);

// 兜底：后端将来若误把打码值或密钥条目字段写进 detail，也不以原键回显。
// upstream_key_id / upstream_key_name 已在 HANDLED_KEYS 里正常显示；这里兜住
// mask、key_prefix 与其余 upstream_key* 变体（含裸 upstream_key）。
const SENSITIVE_KEY =
  /token|secret|password|api[_-]?key|authorization|cookie|key_cipher|key_prefix|mask|^upstream_key/i;

const REQUEST_TYPE_LABELS: Record<string, string> = {
  chat: '对话',
  count_tokens: 'Token 计数',
  embedding: '向量',
  image: '图片',
  audio: '音频',
  video: '视频',
};

const PROTOCOL_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

const MODE_LABELS: Record<string, string> = {
  primary_backup: '主备',
  regular: '常规',
};

const ABORT_STAGE_LABELS: Record<string, string> = {
  pre_upstream: '请求上游前',
  awaiting_upstream_headers: '等待上游响应头',
  upstream_responded: '上游已响应',
  streaming: '流式传输中',
  writing_response: '写回响应中',
  unknown: '未知',
};

// 与后端 dispatch.js#GATEWAY_PROBE_PATH 同值；前端不 import 后端模块，各自维护。
const PROBE_VARIANT = '/api/hello';
// 与后端 shared/ai/pricing/cost.js#MAX_BILLING_COST 同值（10 的 12 次方元/次）；
// 前端不 import 后端模块，各自维护。只用于「合法金额」显示判定，不参与写入/预算。
const MAX_BILLING_COST = 1_000_000_000_000;
const PROBE_REQUEST_TYPE_LABEL = '连接预热探测';

type DetailRow = [string, string];

function formatMs(value: number): string {
  if (!value || !Number.isFinite(value)) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(2)} 秒`;
}

function positiveInt(value: unknown): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? number : 0;
}

function tokenLine(input: number, output: number): string {
  return `↓${formatNumber(input)} 输入 · ↑${formatNumber(output)} 输出`;
}

function firstByteRow(log: AccessLog): DetailRow | null {
  return log.firstByteMs > 0 && Number.isFinite(log.firstByteMs)
    ? ['首字时间', formatMs(log.firstByteMs)]
    : null;
}

function modeRow(detail: Record<string, unknown>): DetailRow | null {
  const mode = String(detail.mode || '');
  if (!mode) return null;
  return ['聚合模式', MODE_LABELS[mode] || mode];
}

function clientModelRow(detail: Record<string, unknown>): DetailRow | null {
  const model = String(detail.client_model || '');
  return model ? ['请求模型', model] : null;
}

function aiModelRow(detail: Record<string, unknown>): DetailRow | null {
  const name = String(detail.upstream_resource || '');
  if (!name) return null;
  const slug = String(detail.resource_slug || '');
  return ['AI 模型', slug ? `${name} · ${slug}` : name];
}

function modelRow(log: AccessLog): DetailRow | null {
  const model = log.model || String(log.detail.model || '');
  if (!model) return null;
  return [
    '实际模型',
    log.upstreamModel && log.upstreamModel !== model ? `${model} → ${log.upstreamModel}` : model,
  ];
}

function candidateRow(log: AccessLog, detail: Record<string, unknown>): DetailRow | null {
  const aborted = log.status === 499;
  const index = positiveInt(aborted ? detail.abort_candidate_index : detail.candidate_index);
  if (!index) return null;
  const attempts = positiveInt(aborted ? detail.abort_upstream_attempts : detail.upstream_attempts);
  const mode = String(detail.mode || '');
  let candidate: string;
  if (mode === 'primary_backup') {
    candidate = index === 1 ? '主' : `备 ${index - 1}（第 ${index} 个）`;
  } else {
    candidate = `候选 ${index}`;
    if (mode === 'regular') {
      const priority = Number(detail.priority);
      const weight = Number(detail.weight);
      if (Number.isFinite(priority)) candidate += ` · 优先级 ${priority}`;
      if (Number.isFinite(weight)) candidate += ` · 权重 ${weight}`;
    }
  }
  return ['命中候选', attempts ? `${candidate} · 上游请求 ${attempts} 次` : candidate];
}

function upstreamKeyRow(detail: Record<string, unknown>): DetailRow | null {
  const id = detail.upstream_key_id;
  // 契约是 JSON 数字；null / 空串 / 缺失不得被 Number() 归成 0 而误显示「不需要鉴权」。
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return null;
  if (id === 0) return ['上游密钥', '不需要鉴权'];
  const name = String(detail.upstream_key_name || '');
  return ['上游密钥', name ? `${name} (#${id})` : `#${id}`];
}

/* 合法金额：JSON 数字、有限、不小于 0、不超过单次上限（与统计侧同一判定）。 */
function isLegalCost(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_BILLING_COST
  );
}

/* 存储值已是 6 位小数：固定 6 位后去尾 0，接「元」；不走 formatCost。 */
function formatCostYuan(value: number): string {
  return `${value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')} 元`;
}

/* 费用行：四步判定，命中即止；第 4 步不显示。 */
function costRow(detail: Record<string, unknown>): DetailRow | null {
  const cost = detail.cost;
  if (Object.hasOwn(detail, 'cost')) {
    if (isLegalCost(cost)) {
      const tier = typeof detail.cost_tier === 'string' ? detail.cost_tier.trim() : '';
      return ['费用', tier ? `${formatCostYuan(cost)} · ${tier}` : formatCostYuan(cost)];
    }
    return ['费用', '费用未知'];
  }
  const unknown = detail.cost_unknown;
  if (unknown === true || unknown === 1) return ['费用', '费用未知'];
  return null;
}

function cacheTokensRow(detail: Record<string, unknown>): DetailRow | null {
  const cache = detail.cache;
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) return null;
  const cacheRecord = cache as Record<string, unknown>;
  const read = Number(cacheRecord.read_tokens) || 0;
  const write = Number(cacheRecord.creation_tokens) || 0;
  if (!read && !write) return null;
  return ['缓存 Tokens', `读 ${formatNumber(read)} · 写 ${formatNumber(write)}`];
}

function requestTypeRow(detail: Record<string, unknown>, variant: string): DetailRow | null {
  if (variant === PROBE_VARIANT) return ['请求类型', PROBE_REQUEST_TYPE_LABEL];
  const requestType = String(detail.request_type || '');
  if (!requestType) return null;
  return ['请求类型', REQUEST_TYPE_LABELS[requestType] || requestType];
}

function protocolRow(detail: Record<string, unknown>): DetailRow | null {
  const protocol = String(detail.protocol || '');
  if (!protocol) return null;
  return ['协议', PROTOCOL_LABELS[protocol] || protocol];
}

function endpointRow(detail: Record<string, unknown>): DetailRow | null {
  const endpoint = String(detail.endpoint_type || '');
  if (!endpoint) return null;
  return ['端点类型', endpoint];
}

function requestIdRow(detail: Record<string, unknown>): DetailRow | null {
  return detail.request_id ? ['请求 ID', String(detail.request_id)] : null;
}

function upstreamRequestIdRow(detail: Record<string, unknown>): DetailRow | null {
  return detail.upstream_request_id ? ['上游请求 ID', String(detail.upstream_request_id)] : null;
}

function abortStageRow(detail: Record<string, unknown>): DetailRow | null {
  const stage = String(detail.abort_stage || '');
  if (!stage) return null;
  return ['中断阶段', ABORT_STAGE_LABELS[stage] || stage];
}

function abortStatusRow(detail: Record<string, unknown>): DetailRow | null {
  const status = Number(detail.abort_upstream_status);
  if (!Number.isSafeInteger(status) || status < 0) return null;
  return ['上游状态', status === 0 ? '无记录' : String(status)];
}

function usageSourceRow(detail: Record<string, unknown>): DetailRow | null {
  return detail.no_usage_from_upstream ? ['用量来源', '上游未报告，本地估算'] : null;
}

function errorRow(detail: Record<string, unknown>): DetailRow | null {
  const error = detail.error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const errorRecord = error as Record<string, unknown>;
  const type = String(errorRecord.type || '未知错误');
  const code = errorRecord.code ? `，上游状态 ${String(errorRecord.code)}` : '';
  return ['错误', `${type}${code}（返回 ${String(errorRecord.status_code || 0)}）`];
}

function streamErrorRow(detail: Record<string, unknown>): DetailRow | null {
  return detail.stream_error === true ? ['流式错误', '是'] : null;
}

function pushRow(rows: DetailRow[], row: DetailRow | null): void {
  if (row) rows.push(row);
}

function aiRows(log: AccessLog): DetailRow[] {
  const detail = log.detail;
  const rows: DetailRow[] = [];
  if (log.variant === PROBE_VARIANT) {
    rows.push(['传输方式', log.isStream ? '流式' : '非流式']);
    pushRow(rows, requestTypeRow(detail, log.variant));
    pushRow(rows, requestIdRow(detail));
    return rows;
  }
  pushRow(rows, firstByteRow(log));
  pushRow(rows, modeRow(detail));
  pushRow(rows, clientModelRow(detail));
  pushRow(rows, aiModelRow(detail));
  pushRow(rows, modelRow(log));
  pushRow(rows, candidateRow(log, detail));
  pushRow(rows, upstreamKeyRow(detail));
  pushRow(
    rows,
    log.inputTokens > 0 || log.outputTokens > 0
      ? ['Tokens', tokenLine(log.inputTokens, log.outputTokens)]
      : null,
  );
  pushRow(rows, cacheTokensRow(detail));
  pushRow(rows, costRow(detail));
  rows.push(['传输方式', log.isStream ? '流式' : '非流式']);
  pushRow(rows, requestTypeRow(detail, log.variant));
  pushRow(rows, protocolRow(detail));
  pushRow(rows, endpointRow(detail));
  pushRow(rows, requestIdRow(detail));
  pushRow(rows, upstreamRequestIdRow(detail));
  if (log.status === 499) {
    pushRow(rows, abortStageRow(detail));
    pushRow(rows, abortStatusRow(detail));
  }
  pushRow(rows, usageSourceRow(detail));
  pushRow(rows, errorRow(detail));
  pushRow(rows, streamErrorRow(detail));
  return rows;
}

function extraRows(detail: Record<string, unknown>): [string, string][] {
  const rows: [string, string][] = [];
  for (const [key, value] of Object.entries(detail)) {
    if (HANDLED_KEYS.has(key) || SENSITIVE_KEY.test(key)) continue;
    if (value === null || value === undefined || value === '') continue;
    if (typeof value === 'object') continue;
    rows.push([key, String(value)]);
  }
  return rows;
}

function accessKeyRow(log: AccessLog): DetailRow | null {
  const label = accessKeyLabel(log.accessKeyId, log.accessKeyName, log.accessKeyMask);
  return label ? ['访问密钥（聚合）', label] : null;
}

function detailRows(log: AccessLog): [string, string][] {
  const rows: [string, string][] = [
    ['时间', formatDateTime(log.createdAt)],
    ['日志 ID', `#${log.id}`],
    ['类型', accessKindLabel(log.kind)],
    [
      log.kind === 'ai' ? 'AI 聚合' : '目标',
      [log.targetName, log.slug].filter(Boolean).join(' · ') || '—',
    ],
  ];
  pushRow(rows, accessKeyRow(log));
  rows.push(
    ['请求', [log.method, log.path].filter(Boolean).join(' ') || '—'],
    ['状态', log.status ? `${log.status}${log.status >= 400 ? '（失败）' : ''}` : '—'],
    ['流量', formatBytes(log.bytes)],
    ['总耗时', formatMs(log.durationMs)],
  );
  if (log.kind === 'ai') rows.push(...aiRows(log));
  rows.push(['来源 IP', log.ip || '—']);
  rows.push(['User-Agent', log.userAgent || '—']);
  rows.push(...extraRows(log.detail));
  return rows;
}

function AccessLogFields({ log }: { log: AccessLog }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="text-label font-semibold text-text">日志字段</h2>
      <dl className="grid grid-cols-1 gap-y-2 text-body md:grid-cols-[auto_minmax(0,1fr)] md:gap-x-3">
        {detailRows(log).map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col gap-0.5 md:contents">
            <dt className="text-meta text-muted">{label}</dt>
            <dd className="min-w-0 break-words font-mono text-meta text-text-soft">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function AccessLogDetail({
  log,
  onOpenChange,
}: {
  log: AccessLog | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={Boolean(log)} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        data-testid="sheet-access-log"
        className="lg:left-auto lg:right-0 lg:top-0 lg:h-dvh lg:max-h-dvh lg:w-[560px] lg:max-w-[560px] lg:translate-x-0 lg:translate-y-0 lg:rounded-none lg:rounded-l-lg"
      >
        <DialogHeader>
          <DialogTitle>访问日志详情</DialogTitle>
          {log ? (
            <p className="text-meta text-muted">
              {accessKindLabel(log.kind)} · {formatDateTime(log.createdAt)}
            </p>
          ) : null}
        </DialogHeader>
        <DialogBody className="flex flex-col gap-5">
          {log ? (
            <>
              {log.kind === 'ai' ? <AttributionSection key={log.id} logId={log.id} /> : null}
              <AccessLogFields log={log} />
            </>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
