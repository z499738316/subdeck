import * as React from 'react';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import type { TvboxTemplateInfo, TvboxTemplatePreview } from './types';

export function useTvboxTemplateForm(
  open: boolean,
  resource: ResourceView,
  initial: Pick<TvboxTemplateInfo, 'epgTemplate' | 'logoTemplate'> | null | undefined,
  onSaved: (() => void) | undefined,
  onClose: () => void,
) {
  const [epg, setEpg] = React.useState('');
  const [logo, setLogo] = React.useState('');
  const [preview, setPreview] = React.useState<TvboxTemplatePreview | null>(null);
  const [busy, setBusy] = React.useState<'preview' | 'save' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setEpg(initial?.epgTemplate || '');
    setLogo(initial?.logoTemplate || '');
    setPreview(null);
    setError(null);
  }, [open, initial]);
  const runPreview = async () => {
    setBusy('preview');
    setError(null);
    try {
      setPreview(
        (
          await api.previewTvboxTemplates(resource.id, {
            epgTemplate: epg,
            logoTemplate: logo,
          })
        ).data,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      await api.saveTvboxTemplates(resource.id, { epgTemplate: epg, logoTemplate: logo });
      toast.success('TVBox 模板已保存');
      onSaved?.();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return { epg, setEpg, logo, setLogo, preview, busy, error, runPreview, save };
}
