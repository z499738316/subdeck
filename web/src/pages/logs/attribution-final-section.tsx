import { Badge } from '@/components/ui/badge';
import {
  attributionEndpointLabel,
  attributionResponseTypeLabel,
  errorCategoryLabel,
} from './attribution-labels';
import {
  abortStageText,
  finalStepText,
  modelText,
  resourceText,
  upstreamKeyText,
  type AttributionFinal,
} from './attribution-model';
import { AttributionDl, AttributionGroup, AttributionRow, StatusBadge } from './attribution-parts';

function FinalRows({ final }: { final: AttributionFinal }) {
  return (
    <>
      <AttributionRow label="客户端状态">
        <StatusBadge status={final.clientStatus} />
      </AttributionRow>
      <AttributionRow label="错误类别">{errorCategoryLabel(final.errorCategory)}</AttributionRow>
      <AttributionRow label="最终候选">
        {finalStepText(
          '候选',
          final.finalCandidateIndex,
          '未进入候选',
          final.finalResourceName,
          final.finalModel,
        )}
      </AttributionRow>
      <AttributionRow label="最终尝试">
        {finalStepText(
          '尝试',
          final.finalAttemptIndex,
          '未触达上游',
          final.finalResourceName,
          final.finalModel,
        )}
      </AttributionRow>
      <AttributionRow label="最终资源">
        {resourceText(final.finalResourceName, final.finalResourceSlug)}
      </AttributionRow>
      <AttributionRow label="最终模型">
        {modelText(final.finalModel, final.finalUpstreamModel)}
      </AttributionRow>
      <AttributionRow label="端点类型">
        {attributionEndpointLabel(final.finalEndpointType)}
      </AttributionRow>
      <AttributionRow label="最终上游密钥">
        {upstreamKeyText(
          final.finalUpstreamKeyOrdinal,
          final.finalUpstreamKeyId,
          final.finalUpstreamKeyName,
          final.finalUpstreamKeyPrefix,
        )}
      </AttributionRow>
      <AttributionRow label="候选 / 尝试总数">
        {`${final.candidatesTotal} 个候选 · ${final.attemptsTotal} 次尝试`}
      </AttributionRow>
      <AttributionRow label="重试 / 切换">
        {`重试 ${final.retryCount} 次 · 切换 ${final.failoverCount} 次`}
      </AttributionRow>
    </>
  );
}

function FinalFlags({ final }: { final: AttributionFinal }) {
  const showAbort = final.clientStatus === 499 || Boolean(final.abortStage);
  return (
    <>
      {final.streamError ? (
        <AttributionRow label="流式错误">
          <Badge tone="warn">是</Badge>
        </AttributionRow>
      ) : null}
      {showAbort ? (
        <AttributionRow label="中断阶段">{abortStageText(final.abortStage)}</AttributionRow>
      ) : null}
      <AttributionRow label="响应类型">
        {attributionResponseTypeLabel(final.responseType)}
      </AttributionRow>
      <AttributionRow label="归因记录">
        {final.truncated ? '超出上限，显示部分' : '完整'}
      </AttributionRow>
    </>
  );
}

export function AttributionFinalSection({ final }: { final: AttributionFinal }) {
  return (
    <AttributionGroup id="attribution-final" title="最终结果">
      <AttributionDl>
        <FinalRows final={final} />
        <FinalFlags final={final} />
      </AttributionDl>
    </AttributionGroup>
  );
}
