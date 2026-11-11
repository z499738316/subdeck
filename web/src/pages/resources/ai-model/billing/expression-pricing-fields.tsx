import { Controller } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { CodeEditor } from '@/components/common/code-editor';
import { FormField } from '@/components/common/form-field';
import {
  EXPRESSION_MAX,
  PRICING_EXAMPLES,
  PRICING_FUNCTIONS,
  PRICING_VARIABLES,
} from '../constants';
import type { AiModelEditor } from '../use-ai-model-editor';

function ExpressionHelp() {
  return (
    <details className="rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <summary className="cursor-pointer text-meta font-medium text-text-soft">
        变量与函数帮助
      </summary>
      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <div className="eyebrow mb-1">变量</div>
          <ul className="space-y-0.5 text-meta text-muted">
            {PRICING_VARIABLES.map((item) => (
              <li key={item.name}>
                <code className="font-mono text-text-soft">{item.name}</code> · {item.description}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="eyebrow mb-1">函数</div>
          <ul className="space-y-0.5 text-meta text-muted">
            {PRICING_FUNCTIONS.map((item) => (
              <li key={item.name}>
                <code className="font-mono text-text-soft">{item.name}</code> · {item.description}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </details>
  );
}

export function ExpressionPricingFields({ editor }: { editor: AiModelEditor }) {
  const { form, values } = editor;
  const error = form.formState.errors.pricingExpression?.message;
  return (
    <div className="flex flex-col gap-2">
      <FormField
        label="计费表达式"
        hint="最多 2000 字符；服务端表达式求值，试算不落库"
        error={error}
        counter={`${values.pricingExpression.length}/${EXPRESSION_MAX}`}
      >
        <Controller
          control={form.control}
          name="pricingExpression"
          render={({ field }) => (
            <div data-testid="editor-codemirror">
              <CodeEditor
                language="text"
                value={field.value}
                onChange={field.onChange}
                onSave={editor.submit}
                height={220}
                ariaLabel="计费表达式"
              />
            </div>
          )}
        />
      </FormField>
      <div className="flex flex-wrap gap-1.5">
        {PRICING_EXAMPLES.map((example) => (
          <Button
            key={example.label}
            variant="secondary"
            size="sm"
            title={example.expression}
            onClick={() =>
              form.setValue('pricingExpression', example.expression, {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
          >
            {example.label}
          </Button>
        ))}
      </div>
      <ExpressionHelp />
    </div>
  );
}
