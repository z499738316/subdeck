import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/api-types';
import { copyText } from '@/lib/copy';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  asText,
  isRecord,
  normalizeStatusPage,
  statusSlugError,
  type StatusPageConfig,
} from './services-model';

function invalidateFamily(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.familyStatus }),
    queryClient.invalidateQueries({ queryKey: queryKeys.familyServices }),
  ]);
}

export function useStatusPageForm(statusPage: StatusPageConfig) {
  const [enabled, setEnabled] = React.useState(statusPage.enabled);
  const [slug, setSlug] = React.useState(statusPage.slug);
  const [slugError, setSlugError] = React.useState<string | null>(null);
  React.useEffect(() => {
    setEnabled(statusPage.enabled);
    setSlug(statusPage.slug);
  }, [statusPage.enabled, statusPage.slug]);
  return {
    enabled,
    setEnabled,
    slug,
    setSlug,
    slugError,
    setSlugError,
    changeSlug: (value: string) => {
      setSlug(value);
      setSlugError(null);
    },
    validateSlug: () => {
      const nextError = statusSlugError(slug);
      setSlugError(nextError);
      return nextError;
    },
    blurSlug: () => setSlugError(statusSlugError(slug)),
  };
}

export function useStatusPageSave(
  form: ReturnType<typeof useStatusPageForm>,
  onToken: (token: string, publicPath: string) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: JsonObject) => api.saveStatusPage(input),
    onSuccess: (data) => {
      const source = isRecord(data) ? data : {};
      const next = normalizeStatusPage(source.statusPage);
      const nextToken = asText(source.token);
      if (nextToken) onToken(nextToken, next.publicPath);
      form.setEnabled(next.enabled);
      form.setSlug(next.slug);
      form.setSlugError(null);
      void invalidateFamily(queryClient);
      toast.success(nextToken ? '状态页已生成新的访问密钥' : '公开状态页设置已保存');
    },
    onError: (saveError) => toast.error(errorMessage(saveError)),
  });
}

export function useStatusPageClear(onDone: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.clearStatusPage(),
    onSuccess: () => {
      onDone();
      void invalidateFamily(queryClient);
      toast.success('已清除访问密钥并停用公开状态页');
    },
    onError: (clearError) => toast.error(errorMessage(clearError)),
  });
}

export function useStatusPageLink() {
  const [linkPending, setLinkPending] = React.useState(false);
  const runLink = async (mode: 'copy' | 'preview') => {
    setLinkPending(true);
    try {
      const raw = await api.statusPageLink();
      const url = asText((isRecord(raw) ? raw : {}).url);
      if (!url) throw new Error('缺少访问链接');
      if (mode === 'preview') {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        const result = await copyText(url);
        if (result.ok) toast.success('已复制');
        else toast.error(result.reason);
      }
    } catch (linkError) {
      toast.error(errorMessage(linkError));
    } finally {
      setLinkPending(false);
    }
  };
  return { linkPending, runLink };
}

export function useStatusPageController(statusPage: StatusPageConfig) {
  const form = useStatusPageForm(statusPage);
  const [oneTime, setOneTime] = React.useState<{ token: string; publicPath: string } | null>(null);
  const save = useStatusPageSave(form, (token, publicPath) => setOneTime({ token, publicPath }));
  const clear = useStatusPageClear(() => setOneTime(null));
  const link = useStatusPageLink();
  const saveAction = () => {
    if (form.validateSlug()) return;
    save.mutate({ enabled: form.enabled, slug: form.slug.trim() });
  };
  const rotateAction = () =>
    save.mutate({
      enabled: statusPage.enabled,
      slug: statusPage.slug,
      rotateToken: true,
    });
  return {
    form,
    oneTime,
    dismissToken: () => setOneTime(null),
    save,
    clear,
    link,
    saveAction,
    rotateAction,
    clearAction: () => clear.mutate(),
  };
}
