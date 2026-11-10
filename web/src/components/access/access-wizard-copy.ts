import * as React from 'react';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { isRecord } from '@/lib/utils';
import { copyKindLabel, type GuideCopyKind } from './access-wizard-model';

function copiedValue(raw: unknown): string {
  if (!isRecord(raw)) return '';
  return typeof raw.value === 'string' ? raw.value : '';
}

export function useGuideCopy(apiType: string, idText: string) {
  const [confirmKind, setConfirmKind] = React.useState<GuideCopyKind | null>(null);
  const [copyingKind, setCopyingKind] = React.useState<GuideCopyKind | null>(null);

  const runCopy = async (kind: GuideCopyKind) => {
    setCopyingKind(kind);
    try {
      const raw = await api.copyClientGuide(apiType, idText, kind);
      const value = copiedValue(raw);
      if (!value) throw new Error('没有可复制的内容');
      const result = await copyText(value);
      if (result.ok) toast.success(`${copyKindLabel(kind)}已复制到剪贴板`);
      else toast.error(result.reason);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setCopyingKind(null);
    }
  };

  return { confirmKind, setConfirmKind, copyingKind, runCopy };
}
