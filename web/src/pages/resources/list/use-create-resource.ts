import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ResourceView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { buildCreateInput, type NewResourceValues } from './new-resource-schema';

async function importContent(values: NewResourceValues): Promise<string | undefined> {
  if (values.kind === 'opml' || values.kind === 'ai_model' || !values.sourceUrl.trim()) {
    return undefined;
  }
  const preview = await api.importResource({
    url: values.sourceUrl.trim(),
    kind: values.kind,
    // 导入预览同样是 strict schema：ruleType 只对 rules 发送，空串会 422。
    ...(values.kind === 'rules' ? { ruleType: values.ruleType } : {}),
  });
  const warnings = preview.data.warnings;
  if (Array.isArray(warnings) && warnings.length) {
    toast.warn(warnings[0]);
  }
  return typeof preview.data.content === 'string' ? preview.data.content : undefined;
}

export function useCreateResource(onCreated: (resource: ResourceView) => void) {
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
      onCreated(result.data.resource);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setImportNote('');
    }
  };

  return { submit, busy, error, importNote };
}
