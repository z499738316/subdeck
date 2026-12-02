import type { AggregateKind } from '@/lib/api-types';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';

export function newFormForKind(
  previous: AggregateFormState,
  kind: AggregateKind,
): AggregateFormState {
  return {
    ...createAggregateForm(null),
    kind,
    name: previous.name,
    enabled: previous.enabled,
    expiry: previous.expiry,
    tokenEnabled: previous.tokenEnabled,
    tokenKind: previous.tokenKind,
    tokenValue: previous.tokenValue,
  };
}
