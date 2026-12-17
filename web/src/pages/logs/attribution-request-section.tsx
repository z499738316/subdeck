import { CopyButton } from '@/components/common/copy-button';
import { formatDateTime } from '@/lib/format';
import {
  attributionEndpointLabel,
  attributionProtocolLabel,
  attributionResponseTypeLabel,
  errorCategoryLabel,
} from './attribution-labels';
import {
  attributionCostText,
  attributionDurationText,
  maskedAccessKeyLabel,
  resourceText,
  tokenSummary,
  type AttributionRequest,
} from './attribution-model';
import { AttributionDl, AttributionGroup, AttributionRow, StatusBadge } from './attribution-parts';

function RequestIdRow({ requestId }: { requestId: string }) {
  return (
    <AttributionRow label="请求 ID">
      <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="min-w-0 break-all">{requestId || '—'}</span>
        <CopyButton
          value={requestId}
          label="复制请求 ID"
          aria-label="复制请求 ID"
          disabled={!requestId}
        />
      </span>
    </AttributionRow>
  );
}

function RequestResultRow({ status, errorCategory }: { status: number; errorCategory: string }) {
  return (
    <AttributionRow label="结果">
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <StatusBadge status={status} />
        <span>{errorCategoryLabel(errorCategory)}</span>
      </span>
    </AttributionRow>
  );
}

export function AttributionRequestSection({ request }: { request: AttributionRequest }) {
  const tokens = tokenSummary(
    request.inputTokens,
    request.outputTokens,
    request.cacheReadTokens,
    request.cacheWriteTokens,
  );
  return (
    <AttributionGroup id="attribution-request" title="请求摘要">
      <AttributionDl>
        <RequestIdRow requestId={request.requestId} />
        <AttributionRow label="时间">{formatDateTime(request.at)}</AttributionRow>
        <AttributionRow label="聚合">
          {resourceText(request.aggregateName, request.aggregateSlug)}
        </AttributionRow>
        <AttributionRow label="客户端模型">{request.clientModel || '—'}</AttributionRow>
        <AttributionRow label="协议">{attributionProtocolLabel(request.protocol)}</AttributionRow>
        <AttributionRow label="端点类型">
          {attributionEndpointLabel(request.endpointType)}
        </AttributionRow>
        <AttributionRow label="传输方式">{request.isStream ? '流式' : '非流式'}</AttributionRow>
        <AttributionRow label="访问密钥">
          {maskedAccessKeyLabel(request.accessKeyId, request.accessKeyName, request.accessKeyMask)}
        </AttributionRow>
        <RequestResultRow status={request.status} errorCategory={request.errorCategory} />
        <AttributionRow label="总耗时">
          {attributionDurationText(request.durationMs)}
        </AttributionRow>
        <AttributionRow label="响应类型">
          {attributionResponseTypeLabel(request.responseType)}
        </AttributionRow>
        {tokens ? <AttributionRow label="Token">{tokens}</AttributionRow> : null}
        <AttributionRow label="费用">
          {attributionCostText(request.cost, request.costUnknown)}
        </AttributionRow>
      </AttributionDl>
    </AttributionGroup>
  );
}
