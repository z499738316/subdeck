import { useEffect, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router-dom';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { NewResourceDialogBody, NewResourceDialogFooter } from './new-resource-dialog-body';
import type { CreateKind } from './new-resource-kind-picker';
import {
  NEW_RESOURCE_DEFAULTS,
  newResourceSchema,
  type NewResourceValues,
} from './new-resource-schema';
import { useCreateResource } from './use-create-resource';

function newResourceDialogView({
  open,
  requestClose,
  discard,
  form,
  kind,
  create,
  onSubscription,
}: {
  open: boolean;
  requestClose: (next: boolean) => void;
  discard: { open: boolean; stay: () => void; confirm: () => void };
  form: UseFormReturn<NewResourceValues>;
  kind: CreateKind;
  create: ReturnType<typeof useCreateResource>;
  onSubscription: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent
        size="lg"
        data-testid="dialog-new-resource"
        aria-describedby="new-resource-desc"
      >
        <DialogHeader>
          <DialogTitle>新建资源</DialogTitle>
          <DialogDescription id="new-resource-desc">
            选择类型并命名，创建后进入编辑器。类型与规则子类型创建后不可更改。
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <NewResourceDialogBody
            form={form}
            kind={kind}
            importNote={create.importNote}
            error={create.error}
            onSubscription={onSubscription}
            onSubmit={form.handleSubmit(create.submit)}
          />
        </DialogBody>
        <NewResourceDialogFooter
          kind={kind}
          busy={create.busy}
          onCancel={() => requestClose(false)}
        />
      </DialogContent>
      <DirtyGuardDialog open={discard.open} onStay={discard.stay} onDiscard={discard.confirm} />
    </Dialog>
  );
}

export function NewResourceDialog({
  open,
  onOpenChange,
  initialKind = 'rules',
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialKind?: CreateKind;
  onCreated?: () => void;
}) {
  const navigate = useNavigate();
  const [discardOpen, setDiscardOpen] = useState(false);
  const form = useForm<NewResourceValues>({
    resolver: zodResolver(newResourceSchema),
    defaultValues: { ...NEW_RESOURCE_DEFAULTS, kind: initialKind },
    mode: 'onBlur',
  });
  const kind = form.watch('kind');
  const create = useCreateResource((resource) => {
    form.reset({ ...NEW_RESOURCE_DEFAULTS, kind: initialKind });
    onOpenChange(false);
    onCreated?.();
    navigate(`/r/${resource.id}`);
  });

  useEffect(() => {
    if (open) form.reset({ ...NEW_RESOURCE_DEFAULTS, kind: initialKind });
  }, [open, initialKind, form]);

  const requestClose = (next: boolean) => {
    if (next || !form.formState.isDirty || create.busy) onOpenChange(next);
    else setDiscardOpen(true);
  };

  const subscription = () => {
    onOpenChange(false);
    navigate('/aggregates?kind=substore');
  };

  return newResourceDialogView({
    open,
    requestClose,
    discard: {
      open: discardOpen,
      stay: () => setDiscardOpen(false),
      confirm: () => {
        setDiscardOpen(false);
        onOpenChange(false);
      },
    },
    form,
    kind,
    create,
    onSubscription: subscription,
  });
}
