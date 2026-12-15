import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import type { SubscriptionEngineEnvelope } from '@/lib/api/aggregates';
import type { SubscriptionSummary } from './subscription-model';
import type { AggregateFormState, AggregateResourcesState } from './aggregate-model';
import { SubstoreFields } from './kind-fields-substore';
import { RulesFields } from './kind-fields-rules';
import { TvboxFields } from './kind-fields-tvbox';
import { BookSourceFields } from './kind-fields-book-source';
import { AiFields } from './kind-fields-ai';
import { ProfileFields } from './kind-fields-profile';
import { FileFields } from './kind-fields-file';

export interface GenericKindProps {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  resources: Resource[];
  subscriptions: SubscriptionSummary[];
  overview?: SubscriptionEngineEnvelope;
  existing?: Aggregate | null;
  resourcesState?: AggregateResourcesState;
  showErrors?: boolean;
  errors?: string[];
}

function kindFieldsView(props: GenericKindProps) {
  const { form, patch, resources, subscriptions, overview, existing, resourcesState } = props;
  const showErrors = props.showErrors;
  const errors = props.errors;
  switch (form.kind) {
    case 'substore':
      return (
        <SubstoreFields
          form={form}
          patch={patch}
          subscriptions={subscriptions}
          overview={overview}
        />
      );
    case 'rules':
      return <RulesFields form={form} patch={patch} resources={resources} existing={existing} />;
    case 'tvbox':
      return (
        <TvboxFields
          form={form}
          patch={patch}
          resources={resources}
          resourcesState={resourcesState}
        />
      );
    case 'book_source':
      return <BookSourceFields form={form} patch={patch} resources={resources} />;
    case 'ai':
      return (
        <AiFields
          form={form}
          patch={patch}
          existing={existing}
          resources={resources}
          resourcesState={resourcesState}
          showErrors={showErrors}
          errors={errors}
        />
      );
    case 'file':
      return (
        <FileFields
          form={form}
          patch={patch}
          resources={resources}
          resourcesState={resourcesState}
          showErrors={showErrors}
          existing={existing}
        />
      );
    case 'profile':
      return <ProfileFields form={form} existing={existing} />;
    default:
      return null;
  }
}

export function AggregateKindFields(props: GenericKindProps) {
  return kindFieldsView(props);
}
