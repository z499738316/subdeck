/*
 * 聚合编辑器内的访问密钥分区（02 §2.9）：编辑态内联共享面板；新建态保留
 * 「创建后启用访问密钥」开关与可选首枚密钥。编辑保存不提交 accessToken。
 */
import * as React from 'react';
import { KeyRound } from 'lucide-react';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { SectionPanel } from '@/components/common/section-panel';
import { SecretField } from '@/components/common/secret-field';
import { Switch } from '@/components/ui/switch';
import { generateSkAccessToken, type AggregateFormState } from './aggregate-model';
import { InlineNote } from './ui-bits';
import { AggregateKeysPanel } from './keys/aggregate-keys-panel';

type Patch = (next: Partial<AggregateFormState>) => void;

export interface AggregateAccessKeySectionProps {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  /** AI 编辑器：由 SectionPanel 提供分区标题与边框。 */
  panel?: boolean;
  sectionRef?: React.RefObject<HTMLDivElement | null>;
}

function KeySectionHeading() {
  return (
    <span className="inline-flex items-center gap-2">
      <KeyRound aria-hidden className="size-4 text-muted" />
      访问密钥
    </span>
  );
}

function forcedKind(form: AggregateFormState): boolean {
  return form.kind === 'ai' || form.kind === 'profile';
}

/** 打开开关：保留已输入值；否则生成一把，避免保存被空密钥校验拦截。 */
function enablePatch(form: AggregateFormState): Partial<AggregateFormState> {
  if (form.tokenKind === 'set' && form.tokenValue.trim()) {
    return { tokenEnabled: true, tokenKind: 'set' };
  }
  return { tokenEnabled: true, tokenKind: 'set', tokenValue: generateSkAccessToken() };
}

function CreateKeyControls({ form, patch }: { form: AggregateFormState; patch: Patch }) {
  const forced = forcedKind(form);
  const enabled = forced || form.tokenEnabled;
  const toggle = (checked: boolean) => {
    if (forced) return;
    patch(
      checked ? enablePatch(form) : { tokenEnabled: false, tokenKind: 'clear', tokenValue: '' },
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor="aggregate-key-enabled"
        className="flex min-h-10 items-center justify-between gap-3 text-body text-text"
      >
        <span>
          创建后启用访问密钥
          <span className="block text-meta text-muted">
            {forced
              ? '该类型必须启用；保存后可在访问密钥面板管理。'
              : '启用后公开链接需要密钥；保存后可在访问密钥面板管理。'}
          </span>
        </span>
        <Switch
          id="aggregate-key-enabled"
          checked={enabled}
          disabled={forced}
          aria-label="创建后启用访问密钥"
          onCheckedChange={toggle}
        />
      </label>
      {enabled ? (
        <SecretField
          mode="new"
          id="aggregate-first-key"
          label="首枚密钥"
          value={form.tokenValue}
          minLength={16}
          hint="留空自动生成；创建后不可编辑。"
          onChange={(value) => patch({ tokenKind: 'set', tokenValue: value })}
        />
      ) : (
        <InlineNote>公开链接匿名可读。</InlineNote>
      )}
    </div>
  );
}

function EditKeySection({
  existing,
  panel,
  sectionRef,
}: {
  existing: Aggregate;
  panel: boolean;
  sectionRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const body = (
    <>
      <InlineNote>密钥操作立即生效，不随聚合保存。</InlineNote>
      <AggregateKeysPanel aggregate={existing} mode="inline" />
    </>
  );
  if (panel) {
    return (
      <SectionPanel
        title={<KeySectionHeading />}
        bodyClassName="flex flex-col gap-2"
        data-testid="ai-token-section"
      >
        <div ref={sectionRef} tabIndex={-1} className="flex flex-col gap-2 outline-none">
          {body}
        </div>
      </SectionPanel>
    );
  }
  return (
    <section data-testid="aggregate-access-key-section" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-label font-semibold text-text">访问密钥</h3>
      {body}
    </section>
  );
}

export function AggregateAccessKeySection({
  form,
  patch,
  existing,
  panel = false,
  sectionRef,
}: AggregateAccessKeySectionProps) {
  if (existing) {
    return <EditKeySection existing={existing} panel={panel} sectionRef={sectionRef} />;
  }
  if (panel) {
    return (
      <SectionPanel
        title={<KeySectionHeading />}
        bodyClassName="flex flex-col gap-2"
        data-testid="ai-token-section"
      >
        <CreateKeyControls form={form} patch={patch} />
      </SectionPanel>
    );
  }
  return (
    <div data-testid="aggregate-access-key-section">
      <CreateKeyControls form={form} patch={patch} />
    </div>
  );
}
