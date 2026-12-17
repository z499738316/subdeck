import { Badge } from '@/components/ui/badge';
import {
  attemptErrorCategoryLabel,
  attributionEndpointLabel,
  attributionProtocolLabel,
  attributionResultLabel,
} from './attribution-labels';
import {
  attemptBadges,
  attemptsHeading,
  attributionDurationText,
  candidateModeOf,
  modelText,
  resourceText,
  resultBadge,
  upstreamKeyText,
  type AttributionAttempt,
  type AttributionCandidate,
} from './attribution-model';
import { AttributionDl, AttributionGroup, AttributionRow } from './attribution-parts';

function AttemptHead({
  attempt,
  candidateMode,
  position,
}: {
  attempt: AttributionAttempt;
  candidateMode: string;
  position: number;
}) {
  const result = resultBadge(attempt.result);
  const badges = attemptBadges(attempt, candidateMode, position);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-label font-semibold text-text">尝试 #{attempt.index}</span>
      <Badge tone={result.tone}>{result.label}</Badge>
      <span className="font-mono text-meta text-muted">
        {attempt.candidateIndex ? `候选 #${attempt.candidateIndex}` : '—'}
      </span>
      {badges.map((badge) => (
        <Badge key={badge.label} tone={badge.tone}>
          {badge.label}
        </Badge>
      ))}
    </div>
  );
}

function AttemptDetail({ attempt }: { attempt: AttributionAttempt }) {
  return (
    <AttributionDl className="mt-2 gap-y-1 text-meta">
      <AttributionRow label="资源">
        {resourceText(attempt.resourceName, attempt.resourceSlug)}
      </AttributionRow>
      <AttributionRow label="模型">
        {modelText(attempt.model, attempt.upstreamModel)}
      </AttributionRow>
      <AttributionRow label="端点">{attributionEndpointLabel(attempt.endpointType)}</AttributionRow>
      <AttributionRow label="上游协议">{attributionProtocolLabel(attempt.protocol)}</AttributionRow>
      <AttributionRow label="上游密钥">
        {upstreamKeyText(
          attempt.upstreamKeyOrdinal,
          attempt.upstreamKeyId,
          attempt.upstreamKeyName,
          attempt.upstreamKeyPrefix,
        )}
      </AttributionRow>
      <AttributionRow label="上游状态">
        {attempt.upstreamStatus > 0 ? String(attempt.upstreamStatus) : '无响应'}
      </AttributionRow>
      <AttributionRow label="错误类别">
        {attemptErrorCategoryLabel(attempt.errorCategory)}
      </AttributionRow>
      <AttributionRow label="耗时">{attributionDurationText(attempt.durationMs)}</AttributionRow>
      <AttributionRow label="结果">{attributionResultLabel(attempt.result)}</AttributionRow>
    </AttributionDl>
  );
}

function AttemptCard({
  attempt,
  candidateMode,
  position,
}: {
  attempt: AttributionAttempt;
  candidateMode: string;
  position: number;
}) {
  return (
    <li className="relative min-w-0 rounded-sm border border-border-soft bg-surface p-3">
      <span
        aria-hidden
        className="absolute -left-[27px] top-1.5 hidden size-2.5 rounded-full border-2 border-accent bg-surface min-[720px]:block"
      />
      <AttemptHead attempt={attempt} candidateMode={candidateMode} position={position} />
      <AttemptDetail attempt={attempt} />
    </li>
  );
}

export function AttributionAttemptTimeline({
  attempts,
  candidates,
  total,
}: {
  attempts: AttributionAttempt[];
  candidates: AttributionCandidate[];
  total: number;
}) {
  return (
    <AttributionGroup id="attribution-attempts" title={attemptsHeading(attempts.length, total)}>
      {attempts.length === 0 ? (
        <p className="text-meta text-muted">没有上游尝试：请求在网关侧结束，未触达上游。</p>
      ) : (
        <ol className="relative flex min-w-0 flex-col gap-3 min-[720px]:ml-1 min-[720px]:border-l-2 min-[720px]:border-border-soft min-[720px]:pl-5">
          {attempts.map((attempt, position) => (
            <AttemptCard
              key={`${attempt.index}-${position}`}
              attempt={attempt}
              candidateMode={candidateModeOf(candidates, attempt.candidateIndex)}
              position={position}
            />
          ))}
        </ol>
      )}
    </AttributionGroup>
  );
}
