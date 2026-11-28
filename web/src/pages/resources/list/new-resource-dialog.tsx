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

/** 固定类型的弹窗标题；类型由所在页面决定，不再弹出资源类型选择器。 */
const CREATE_TITLES: Record<CreateKind, string> = {
  rules: '新建规则',
  tvbox_json: '新建 TVBox',
  legado_book_source: '新建书源',
  opml: '新建 OPML',
  ai_model: '新建 AI 模型',
  raw: '新建通用',
};

function createDescription(kind: CreateKind): string {
  if (kind === 'rules') return '命名后创建并进入编辑器；规则子类型创建后不可更改。';
  if (kind === 'opml') return '可先创建空内容，进入编辑器后添加订阅。';
  return '命名后创建并进入编辑器；资源类型创建后不可更改。';
}

function newResourceDialogView({
  open,
  requestClose,
  discard,
  form,
  kind,
  create,
}: {
  open: boolean;
  requestClose: (next: boolean) => void;
  discard: { open: boolean; stay: () => void; confirm: () => void };
  form: UseFormReturn<NewResourceValues>;
  kind: CreateKind;
  create: ReturnType<typeof useCreateResource>;
}) {
  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent
        size="lg"
        className="max-w-[640px]"
        data-testid="dialog-new-resource"
        aria-describedby="new-resource-desc"
      >
        <DialogHeader>
          <DialogTitle>{CREATE_TITLES[kind]}</DialogTitle>
          <DialogDescription id="new-resource-desc">{createDescription(kind)}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <NewResourceDialogBody
            form={form}
            kind={kind}
            importNote={create.importNote}
            error={create.error}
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

/**
 * 通用资源创建弹窗：kind 由所在类型页固定传入，弹窗只保留名称/链接/规则子类型等字段。
 * 新建入口不再显示资源类型选择器（AI/MCP/代理订阅各自使用专用创建流程）。
 */
export function NewResourceDialog({
  open,
  onOpenChange,
  kind = 'rules',
  initialRuleType = 'proxy',
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind?: CreateKind;
  /** /rules/:ruleType 直达时预选子类型；仍可在表单内调整。 */
  initialRuleType?: 'proxy' | 'replace' | 'toc';
  onCreated?: () => void;
}) {
  const navigate = useNavigate();
  const [discardOpen, setDiscardOpen] = useState(false);
  const form = useForm<NewResourceValues>({
    resolver: zodResolver(newResourceSchema),
    defaultValues: { ...NEW_RESOURCE_DEFAULTS, kind, ruleType: initialRuleType },
    mode: 'onBlur',
  });
  const activeKind = form.watch('kind');
  const create = useCreateResource((resource) => {
    form.reset({ ...NEW_RESOURCE_DEFAULTS, kind, ruleType: initialRuleType });
    onOpenChange(false);
    onCreated?.();
    navigate(`/r/${resource.id}`);
  });

  useEffect(() => {
    if (open) form.reset({ ...NEW_RESOURCE_DEFAULTS, kind, ruleType: initialRuleType });
  }, [open, kind, initialRuleType, form]);

  const requestClose = (next: boolean) => {
    if (next || !form.formState.isDirty || create.busy) onOpenChange(next);
    else setDiscardOpen(true);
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
    kind: activeKind,
    create,
  });
}
