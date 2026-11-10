import { FormField } from '@/components/common/form-field';
import { NativeSelect } from '@/components/ui/input';
import type { EditorForm } from './editor-schema';

export function RuleShapeFields({
  local,
  update,
}: {
  local: EditorForm;
  update: (patch: Partial<EditorForm>) => void;
}) {
  return (
    <>
      <FormField label="行为">
        <NativeSelect
          value={local.behavior}
          onChange={(event) => update({ behavior: event.target.value as EditorForm['behavior'] })}
          data-testid="field-behavior"
        >
          <option value="classical">classical</option>
          <option value="domain">domain</option>
          <option value="ipcidr">ipcidr</option>
        </NativeSelect>
      </FormField>
      <FormField label="输出格式">
        <NativeSelect
          value={local.format}
          onChange={(event) => update({ format: event.target.value as EditorForm['format'] })}
          data-testid="field-format"
        >
          <option value="text">text</option>
          <option value="yaml">yaml</option>
        </NativeSelect>
      </FormField>
    </>
  );
}
