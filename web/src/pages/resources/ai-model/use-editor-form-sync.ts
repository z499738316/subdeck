import { useEffect, useRef, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceDetail } from '@/lib/api-types';
import type { AiModelFormValues } from './schema';
import { resourceToForm } from './form-mapping';

export function useEditorFormSync(
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  resource: ResourceDetail,
  values: AiModelFormValues,
  dirty: boolean,
): { hasKey: boolean; setHasKey: (value: boolean) => void } {
  const [hasKey, setHasKey] = useState(() => Boolean(resource.ai?.hasKey));
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    setHasKey(Boolean(resource.ai?.hasKey));
  }, [resource.id, resource.revision, resource.ai?.hasKey]);

  useEffect(() => {
    if (!dirtyRef.current) form.reset(resourceToForm(resource));
  }, [form, resource]);

  useEffect(() => {
    if (values.auth === 'auto' && values.clearKey) {
      form.setValue('clearKey', false, { shouldDirty: true });
    }
  }, [form, values.auth, values.clearKey]);

  return { hasKey, setHasKey };
}
