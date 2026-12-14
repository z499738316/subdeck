import { useEffect, useRef } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceView } from '@/lib/contracts/generated';
import type { AiModelFormValues } from './schema';
import { resourceToForm } from './form-mapping';

/** 资源刷新同步：未 dirty 时重置表单，避免覆盖用户未保存修改。 */
export function useEditorFormSync(
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  resource: ResourceView,
  dirty: boolean,
): void {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (!dirtyRef.current) form.reset(resourceToForm(resource));
  }, [form, resource]);
}
