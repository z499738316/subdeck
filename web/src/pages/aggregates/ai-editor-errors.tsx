import * as React from 'react';
import { Alert } from './ui-bits';
import { targetKeyOf, type AiTargetForm } from './ai-aggregate-model';
import type { AggregateFormState } from './aggregate-model';

export function AiErrorSummary({
  errors,
  onFocus,
}: {
  errors: string[];
  onFocus: (message: string) => void;
}) {
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="flex flex-col gap-1">
        {errors.map((message) => (
          <li key={message}>
            <button
              type="button"
              className="text-left underline-offset-2 hover:underline"
              onClick={() => onFocus(message)}
            >
              {message}
            </button>
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function firstDuplicateKey(targets: AiTargetForm[]): string | null {
  const seen = new Set<string>();
  for (const target of targets) {
    const key = targetKeyOf(target);
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}

function focusTargetKey(
  container: HTMLElement | null,
  key: string | null,
  addRef: React.RefObject<HTMLButtonElement | null>,
) {
  const buttons = container?.querySelectorAll<HTMLElement>('[data-testid^="ai-target-remove-"]');
  const button = key
    ? [...(buttons || [])].find((node) => node.dataset.testid?.endsWith(`-${key}`))
    : undefined;
  (button ?? addRef.current)?.focus();
}

function focusFirstInput(
  container: HTMLElement | null,
  selector: string,
  addRef: React.RefObject<HTMLButtonElement | null>,
) {
  const input = container?.querySelector<HTMLInputElement>(selector);
  (input ?? addRef.current)?.focus();
}

export function useAiErrorFocus(args: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  containerRef: React.RefObject<HTMLDivElement | null>;
  nameRef: React.RefObject<HTMLInputElement | null>;
  addRef: React.RefObject<HTMLButtonElement | null>;
  tokenRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [pending, setPending] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!pending) return;
    const selector =
      pending === 'weight'
        ? 'input[data-testid^="ai-weight-"]'
        : 'input[data-testid^="ai-priority-"]';
    args.containerRef.current?.querySelector<HTMLInputElement>(selector)?.focus();
    setPending(null);
  }, [pending, args.containerRef]);
  const focusError = (message: string) => {
    if (message.startsWith('名称')) return void args.nameRef.current?.focus();
    if (message.includes('至少添加一个目标')) return void args.addRef.current?.focus();
    if (message.startsWith('目标 #')) {
      const match = /^目标 #(\d+)：/.exec(message);
      const index = match ? Number(match[1]) - 1 : 0;
      return focusTargetKey(
        args.containerRef.current,
        targetKeyOf(args.form.aiTargets[index]),
        args.addRef,
      );
    }
    if (message.includes('同一目标不能重复添加')) {
      return focusTargetKey(
        args.containerRef.current,
        firstDuplicateKey(args.form.aiTargets),
        args.addRef,
      );
    }
    if (message.startsWith('优先级')) {
      return focusFirstInput(
        args.containerRef.current,
        'input[data-testid^="ai-priority-"]',
        args.addRef,
      );
    }
    if (message.startsWith('权重')) {
      if (args.form.aiMode !== 'regular') {
        args.patch({ aiMode: 'regular' });
        setPending('weight');
      } else {
        focusFirstInput(args.containerRef.current, 'input[data-testid^="ai-weight-"]', args.addRef);
      }
      return;
    }
    if (message.includes('访问密钥')) return void args.tokenRef.current?.focus();
    args.nameRef.current?.focus();
  };
  return { focusError };
}

export function useFirstErrorFocus(
  errors: string[],
  showErrors: boolean,
  focusError: (message: string) => void,
) {
  const lastSignature = React.useRef('');
  React.useEffect(() => {
    const signature = errors.join('\n');
    if (!showErrors || !signature) {
      lastSignature.current = '';
      return;
    }
    if (lastSignature.current === signature) return;
    lastSignature.current = signature;
    focusError(errors[0]);
  }, [errors, showErrors, focusError]);
}
