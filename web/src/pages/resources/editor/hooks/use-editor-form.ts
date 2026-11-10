import { useCallback, useEffect, useState } from 'react';
import type { ResourceDetail } from '@/lib/api-types';
import { formFromResource, mergeForm, type EditorForm } from '../editor-schema';

/** 设置表单状态；资源 revision 变化（保存/重新加载）时以服务端值为准。 */
export function useEditorForm(resource: ResourceDetail) {
  const [form, setForm] = useState<EditorForm>(() => formFromResource(resource));

  useEffect(() => {
    setForm(formFromResource(resource));
  }, [resource.id, resource.revision, resource]);

  const patch = useCallback((next: Partial<EditorForm>) => {
    setForm((current) => mergeForm(current, next));
  }, []);

  const reset = useCallback(() => {
    setForm(formFromResource(resource));
  }, [resource]);

  return { form, patch, reset };
}

export function useResourceContent(resource: ResourceDetail) {
  const [content, setContent] = useState(() => resource.content ?? '');

  useEffect(() => {
    setContent(resource.content ?? '');
  }, [resource.id, resource.revision, resource]);

  return { content, setContent };
}
