import { Badge } from '@/components/ui/badge';
import { attributionModeLabel, skipReasonLabel } from './attribution-labels';
import {
  candidatePriorityText,
  candidateTypeText,
  candidatesHeading,
  modelText,
  resourceText,
  type AttributionCandidate,
} from './attribution-model';
import { AttributionDl, AttributionGroup, AttributionRow } from './attribution-parts';

function CandidateHead({ candidate }: { candidate: AttributionCandidate }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-label font-semibold text-text">候选 #{candidate.index}</span>
      <Badge tone={candidate.mode === 'primary_backup' ? 'accent' : 'neutral'}>
        {attributionModeLabel(candidate.mode)}
      </Badge>
      {candidate.attempted ? (
        <Badge tone="success">尝试</Badge>
      ) : (
        <Badge tone="neutral">跳过</Badge>
      )}
      {candidate.attempted ? null : (
        <span className="text-meta text-muted">{skipReasonLabel(candidate.skipReason)}</span>
      )}
      {candidate.attemptIndexes.length ? (
        <span className="font-mono text-meta text-muted">
          尝试 {candidate.attemptIndexes.map((index) => `#${index}`).join('、')}
        </span>
      ) : null}
    </div>
  );
}

function CandidateCard({ candidate }: { candidate: AttributionCandidate }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-sm border border-border-soft bg-surface p-3">
      <CandidateHead candidate={candidate} />
      <AttributionDl className="gap-y-1 text-meta">
        <AttributionRow label="资源">
          {resourceText(candidate.resourceName, candidate.resourceSlug)}
        </AttributionRow>
        <AttributionRow label="模型">
          {modelText(candidate.model, candidate.upstreamModel)}
        </AttributionRow>
        <AttributionRow label="类型">
          {candidateTypeText(candidate.modelType, candidate.targetType)}
        </AttributionRow>
        {candidate.mode === 'regular' ? (
          <AttributionRow label="优先级 / 权重">
            {candidatePriorityText(candidate.priority, candidate.weight)}
          </AttributionRow>
        ) : null}
      </AttributionDl>
    </li>
  );
}

export function AttributionCandidateList({
  candidates,
  total,
}: {
  candidates: AttributionCandidate[];
  total: number;
}) {
  return (
    <AttributionGroup
      id="attribution-candidates"
      title={candidatesHeading(candidates.length, total)}
    >
      {candidates.length === 0 ? (
        <p className="text-meta text-muted">没有候选记录：请求未进入候选路由。</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {candidates.map((candidate, position) => (
            <CandidateCard key={`${candidate.index}-${position}`} candidate={candidate} />
          ))}
        </ol>
      )}
    </AttributionGroup>
  );
}
