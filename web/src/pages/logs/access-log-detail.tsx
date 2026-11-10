import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatBytes, formatDateTime, formatNumber } from '@/lib/format';
import { accessKindLabel } from './logs-labels';
import type { AccessLog } from './log-model';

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
  'error',
  'no_usage_from_upstream',
]);

const SENSITIVE_KEY = /token|secret|password|api[_-]?key|authorization|cookie/i;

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

function formatMs(value: number): string {
  if (!value || !Number.isFinite(value)) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(2)} 秒`;
}

function tokenLine(input: number, output: number): string {
  if (!input && !output) return '—';
  return `↓${formatNumber(input)} 输入 · ↑${formatNumber(output)} 输出`;
}

function aiRows(log: AccessLog): [string, string][] {
  const detail = log.detail;
  const rows: [string, string][] = [];
  rows.push(['首字时间', log.firstByteMs ? formatMs(log.firstByteMs) : '—']);
  const channel =
    log.channelName ||
    String(detail.upstream_resource || '') ||
    String(detail.modelName || '') ||
    '未记录渠道';
  rows.push(['渠道', channel]);
  const model = log.model || String(detail.model || '');
  const modelText =
    model && log.upstreamModel && log.upstreamModel !== model
      ? `${model} → ${log.upstreamModel}`
      : model || '—';
  rows.push(['模型', modelText]);
  rows.push(['Tokens', tokenLine(log.inputTokens, log.outputTokens)]);
  const cache = detail.cache;
  if (cache && typeof cache === 'object' && !Array.isArray(cache)) {
    const cacheRecord = cache as Record<string, unknown>;
    const read = Number(cacheRecord.read_tokens) || 0;
    const write = Number(cacheRecord.creation_tokens) || 0;
    if (read || write)
      rows.push(['缓存 Tokens', `读 ${formatNumber(read)} · 写 ${formatNumber(write)}`]);
  }
  rows.push(['传输方式', log.isStream ? '流式' : '非流式']);
  const requestType = String(detail.request_type || '');
  if (requestType) rows.push(['请求类型', REQUEST_TYPE_LABELS[requestType] || requestType]);
  const protocol = String(detail.protocol || '');
  if (protocol) rows.push(['协议', PROTOCOL_LABELS[protocol] || protocol]);
  const endpoint = String(detail.endpoint_type || '');
  if (endpoint) rows.push(['端点类型', endpoint]);
  if (detail.request_id) rows.push(['请求 ID', String(detail.request_id)]);
  if (detail.upstream_request_id) rows.push(['上游请求 ID', String(detail.upstream_request_id)]);
  if (detail.no_usage_from_upstream) rows.push(['用量来源', '上游未报告，本地估算']);
  const error = detail.error;
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const errorRecord = error as Record<string, unknown>;
    const type = String(errorRecord.type || '未知错误');
    const code = errorRecord.code ? `，上游状态 ${String(errorRecord.code)}` : '';
    rows.push(['错误', `${type}${code}（返回 ${String(errorRecord.status_code || 0)}）`]);
  }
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

function detailRows(log: AccessLog): [string, string][] {
  const rows: [string, string][] = [
    ['时间', formatDateTime(log.createdAt)],
    ['日志 ID', `#${log.id}`],
    ['类型', accessKindLabel(log.kind)],
    ['目标', [log.targetName, log.slug].filter(Boolean).join(' · ') || '—'],
    ['请求', [log.method, log.path].filter(Boolean).join(' ') || '—'],
    ['状态', log.status ? `${log.status}${log.status >= 400 ? '（失败）' : ''}` : '—'],
    ['流量', formatBytes(log.bytes)],
    ['总耗时', formatMs(log.durationMs)],
  ];
  if (log.kind === 'ai') rows.push(...aiRows(log));
  rows.push(['来源 IP', log.ip || '—']);
  rows.push(['User-Agent', log.userAgent || '—']);
  rows.push(...extraRows(log.detail));
  return rows;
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
        <DialogBody>
          {log ? (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-body">
              {detailRows(log).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-meta text-muted">{label}</dt>
                  <dd className="min-w-0 break-words font-mono text-meta text-text-soft">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
