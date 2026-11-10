import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ResourceDetail } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { buildCreateInput, type NewResourceValues } from './new-resource-schema';

interface ImportPreview {
  content?: string;
  suggestedName?: string;
  warnings?: string[];
}

async function importContent(values: NewResourceValues): Promise<string | undefined> {
  if (values.kind === 'opml' || values.kind === 'ai_model' || !values.sourceUrl.trim()) {
    return undefined;
  }
  const preview = (await api.importResource({
    url: values.sourceUrl.trim(),
    kind: values.kind,
    ruleType: values.kind === 'rules' ? values.ruleType : '',
  })) as unknown as ImportPreview;
  if (Array.isArray(preview.warnings) && preview.warnings.length) {
    toast.warn(preview.warnings[0]);
  }
  return typeof preview.content === 'string' ? preview.content : undefined;
}

export function useCreateResource(onCreated: (resource: ResourceDetail) => void) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importNote, setImportNote] = useState('');

  const submit = async (values: NewResourceValues) => {
    setBusy(true);
    setError(null);
    try {
      if (values.kind !== 'opml' && values.kind !== 'ai_model' && values.sourceUrl.trim()) {
        setImportNote('正在从第三方链接拉取内容…');
      }
      const content = await importContent(values);
      const result = await api.createResource(buildCreateInput(values, content));
      void queryClient.invalidateQueries({ queryKey: queryKeys.resources });
      toast.success(content === undefined ? '资源已创建' : '已导入并创建资源');
      onCreated(result.resource);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setImportNote('');
    }
  };

  return { submit, busy, error, importNote };
}
