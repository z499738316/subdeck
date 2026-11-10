import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { McpProfile } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';
import { createEndpointToken, extractMcpFieldErrors } from './endpoint';
import {
  defaultTokenValues,
  tokenCreatePayload,
  validateTokenValues,
  type TokenCreateValues,
} from './token-model';
import { TokenCreateFields } from './token-create-fields';
import type { McpEndpointRef } from './types';

export interface TokenCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
  profiles: McpProfile[];
  onCreated: (token: string, tokenName: string) => void;
}

function TokenCreateFooter({ saving, onCancel }: { saving: boolean; onCancel: () => void }) {
  return (
    <DialogFooter>
      <Button type="button" variant="secondary" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button type="submit" variant="primary" loading={saving}>
        创建 Token
      </Button>
    </DialogFooter>
  );
}

export function TokenCreateDialog({
  open,
  onOpenChange,
  endpoint,
  profiles,
  onCreated,
}: TokenCreateDialogProps) {
  const initialProfile = profiles[0]?.key ?? 'readonly';
  const [values, setValues] = React.useState<TokenCreateValues>(() =>
    defaultTokenValues(initialProfile),
  );
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setValues(defaultTokenValues(initialProfile));
    setErrors({});
    setFormError(null);
  }, [open, initialProfile]);

  const mutation = useMutation({
    mutationFn: (payload: ReturnType<typeof tokenCreatePayload>) =>
      createEndpointToken(endpoint, payload),
    onSuccess: (result) => {
      const item = result.item;
      onCreated(result.token, item?.name ?? values.name.trim());
      onOpenChange(false);
    },
    onError: (error) => {
      setErrors(extractMcpFieldErrors(error));
      setFormError(errorMessage(error));
    },
  });

  const patch = (next: Partial<TokenCreateValues>) => setValues((prev) => ({ ...prev, ...next }));

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors = validateTokenValues(values);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length) return;
    mutation.mutate(tokenCreatePayload(values));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !mutation.isPending && onOpenChange(next)}>
      <DialogContent size="md" data-testid="dialog-mcp-token-create">
        <DialogHeader>
          <DialogTitle>新建 MCP Token</DialogTitle>
          <DialogDescription>
            明文只在创建成功后显示一次；服务端只保存哈希与前缀。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogBody className="flex flex-col gap-3">
            <TokenCreateFields
              values={values}
              errors={errors}
              profiles={profiles}
              endpoint={endpoint}
              patch={patch}
            />
            {formError ? (
              <p
                role="alert"
                className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
              >
                {formError}
              </p>
            ) : null}
          </DialogBody>
          <TokenCreateFooter saving={mutation.isPending} onCancel={() => onOpenChange(false)} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
