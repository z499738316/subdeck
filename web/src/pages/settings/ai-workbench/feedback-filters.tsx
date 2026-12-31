/**
 * 回答反馈筛选行（Phase 4 批 5，02-ui §3.1.3）：评分筛选按钮组（全部 / 赞 / 踩，
 * 计数取 summary.totals）+ 角色下拉（summary.byRole，agentId 为 null 不进下拉）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';

/** 回答反馈筛选（评分 + 角色；与游标无关）。 */
export interface FeedbackFilter {
  rating?: 'up' | 'down';
  agentId?: number;
}

export interface RoleOption {
  key: string;
  value: string;
  label: string;
}

function RatingButton({
  active,
  label,
  testId,
  onClick,
}: {
  active: boolean;
  label: string;
  testId: string;
  onClick(): void;
}): React.ReactElement {
  return (
    <Button
      variant={active ? 'secondary' : 'ghost'}
      size="sm"
      aria-pressed={active}
      data-testid={testId}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

export function FeedbackFilters({
  filter,
  totals,
  roleOptions,
  onRating,
  onAgent,
}: {
  filter: FeedbackFilter;
  totals: { up: number; down: number };
  roleOptions: RoleOption[];
  onRating(rating: 'up' | 'down' | undefined): void;
  onAgent(agentId: number | undefined): void;
}): React.ReactElement {
  const rating = filter.rating;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="feedback-filters">
      <div role="group" aria-label="评分筛选" className="flex gap-1">
        <RatingButton
          active={rating === undefined}
          label={`全部 ${totals.up + totals.down}`}
          testId="feedback-rating-all"
          onClick={() => onRating(undefined)}
        />
        <RatingButton
          active={rating === 'up'}
          label={`赞 ${totals.up}`}
          testId="feedback-rating-up"
          onClick={() => onRating('up')}
        />
        <RatingButton
          active={rating === 'down'}
          label={`踩 ${totals.down}`}
          testId="feedback-rating-down"
          onClick={() => onRating('down')}
        />
      </div>
      <NativeSelect
        aria-label="按角色筛选"
        className="lg:w-48"
        data-testid="feedback-role-filter"
        value={filter.agentId === undefined ? '' : String(filter.agentId)}
        onChange={(event) => {
          const value = event.target.value;
          onAgent(value === '' ? undefined : Number(value));
        }}
      >
        <option value="">全部角色</option>
        {roleOptions.map((option) => (
          <option key={option.key} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
