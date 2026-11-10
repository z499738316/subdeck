import type { Aggregate, JsonObject, Resource, SubStoreOverview } from '@/lib/api-types';
import type { AggregateFormState } from './aggregate-model';
import { SubstoreFields } from './kind-fields-substore';
import { RulesFields } from './kind-fields-rules';
import { TvboxFields } from './kind-fields-tvbox';
import { BookSourceFields } from './kind-fields-book-source';
import { AiFields } from './kind-fields-ai';
import { ProfileFields } from './kind-fields-profile';

export interface GenericKindProps {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  resources: Resource[];
  subscriptions: JsonObject[];
  overview?: SubStoreOverview;
  existing?: Aggregate | null;
}

export function AggregateKindFields({
  form,
  patch,
  resources,
  subscriptions,
  overview,
  existing,
}: GenericKindProps) {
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
      return <TvboxFields form={form} patch={patch} resources={resources} />;
    case 'book_source':
      return <BookSourceFields form={form} patch={patch} resources={resources} />;
    case 'ai':
      return <AiFields form={form} patch={patch} resources={resources} />;
    case 'profile':
      return <ProfileFields form={form} existing={existing} />;
    default:
      return null;
  }
}
