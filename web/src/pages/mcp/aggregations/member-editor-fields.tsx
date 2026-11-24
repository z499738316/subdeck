import { FormField } from '@/components/common/form-field';
import { KeyValueEditor, type KeyValueRow } from '@/components/common/key-value-editor';
import { DialogBody } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { AGG_NAME_MAX } from './aggregation-model';
import {
  MEMBER_ARGS_MAX,
  MEMBER_COMMAND_MAX,
  MEMBER_ENV_MAX,
  MEMBER_HEADER_MAX,
  MEMBER_SLUG_MAX,
  MEMBER_TIMEOUT_MAX,
  MEMBER_TIMEOUT_MIN,
  MEMBER_TRANSPORTS,
  type MemberFormState,
  type MemberTransport,
} from './member-model';
import type { PairField } from './member-pairs';

export interface MemberFieldProps {
  form: MemberFormState;
  errors: Record<string, string>;
  onPatch: (patch: Partial<MemberFormState>) => void;
  onSlugInput: () => void;
  onNameInput: (name: string) => void;
  onPairRows: (field: PairField, rows: KeyValueRow[]) => void;
  onRequestReplace: (field: PairField, key: string) => void;
  onRequestClear: (field: PairField, key: string) => void;
  editing: boolean;
}

function MemberTransportFields(props: MemberFieldProps) {
  const { form, errors, onPatch } = props;
  return (
    <>
      <FormField label="传输方式" required error={errors.transport}>
        <Select
          value={form.transport}
          onValueChange={(value) => onPatch({ transport: value as MemberTransport })}
        >
          <SelectTrigger>
            <SelectValue placeholder="选择传输方式" />
          </SelectTrigger>
          <SelectContent>
            {MEMBER_TRANSPORTS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label} · {item.hint}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
      <FormField
        label="调用超时（秒）"
        required
        error={errors.timeout}
        hint={`${MEMBER_TIMEOUT_MIN}–${MEMBER_TIMEOUT_MAX} 秒`}
      >
        <Input
          type="number"
          min={MEMBER_TIMEOUT_MIN}
          max={MEMBER_TIMEOUT_MAX}
          value={form.timeout}
          onChange={(event) => onPatch({ timeout: event.target.value })}
        />
      </FormField>
    </>
  );
}

export function MemberIdentityFields(props: MemberFieldProps) {
  const { form, errors, onPatch, onSlugInput, onNameInput, editing } = props;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="名称"
        required
        error={errors.name}
        counter={`${form.name.length}/${AGG_NAME_MAX}`}
      >
        <Input
          value={form.name}
          maxLength={AGG_NAME_MAX}
          placeholder="例如：GitHub 工具"
          onChange={(event) => onNameInput(event.target.value)}
        />
      </FormField>
      <FormField
        label="slug"
        error={errors.slug}
        hint={
          editing
            ? '留空保持当前 slug；修改会改变工具名前缀'
            : '留空由后端生成；工具名前缀为 <slug>__'
        }
        counter={`${form.slug.length}/${MEMBER_SLUG_MAX}`}
      >
        <Input
          value={form.slug}
          maxLength={MEMBER_SLUG_MAX}
          spellCheck={false}
          placeholder="小写字母/数字/连字符"
          className="font-mono"
          onChange={(event) => {
            onSlugInput();
            onPatch({ slug: event.target.value });
          }}
        />
      </FormField>
      <MemberTransportFields {...props} />
    </div>
  );
}

function MemberCommandFields(props: MemberFieldProps) {
  const { form, errors, onPatch, editing } = props;
  return (
    <>
      <FormField
        label="命令"
        required={!editing}
        error={errors.command}
        hint={editing ? '留空保持当前命令' : '例如：npx、uvx 或绝对路径'}
        counter={`${form.command.length}/${MEMBER_COMMAND_MAX}`}
      >
        <Input
          value={form.command}
          maxLength={MEMBER_COMMAND_MAX}
          spellCheck={false}
          placeholder={editing ? '留空保持当前命令' : 'npx'}
          className="font-mono"
          onChange={(event) => onPatch({ command: event.target.value })}
        />
      </FormField>
      <FormField label="cwd" error={errors.cwd} hint="可选，必须是绝对路径；留空保持当前值">
        <Input
          value={form.cwd}
          spellCheck={false}
          placeholder="/data/mcp-server"
          className="font-mono"
          onChange={(event) => onPatch({ cwd: event.target.value })}
        />
      </FormField>
    </>
  );
}

export function MemberStdioFields(props: MemberFieldProps) {
  const { form, errors, onPatch, onPairRows, onRequestReplace, onRequestClear } = props;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <MemberCommandFields {...props} />
      </div>
      <FormField
        label="参数"
        error={errors.args}
        hint={`每行一个，最多 ${MEMBER_ARGS_MAX} 个，总长度 ≤ 8 KB；编辑时留空保持`}
        counter={`${form.argsText.split('\n').filter(Boolean).length}/${MEMBER_ARGS_MAX}`}
      >
        <Textarea
          value={form.argsText}
          rows={4}
          spellCheck={false}
          placeholder={'-y\n@modelcontextprotocol/server-github'}
          className="font-mono text-meta"
          onChange={(event) => onPatch({ argsText: event.target.value, argsTouched: true })}
        />
      </FormField>
      <FormField
        label="环境变量"
        error={errors.env}
        hint="已保存值只显示掩码；留空保持、填写替换、清除删除。"
      >
        <KeyValueEditor
          rows={form.envRows}
          onChange={(rows) => onPairRows('env', rows)}
          maxRows={MEMBER_ENV_MAX}
          keyLabel="变量名"
          valueLabel="值"
          existingMasked
          onReplace={(key) => onRequestReplace('env', key)}
          onClear={(key) => onRequestClear('env', key)}
        />
      </FormField>
    </div>
  );
}

export function MemberRemoteFields(props: MemberFieldProps) {
  const { form, errors, onPatch, onPairRows, onRequestReplace, onRequestClear, editing } = props;
  return (
    <div className="flex flex-col gap-3">
      <FormField
        label="上游 URL"
        required={!editing}
        error={errors.url}
        hint={editing ? '留空保持当前上游地址' : 'http(s) 或 ws(s)，不允许含账号密码'}
      >
        <Input
          value={form.url}
          spellCheck={false}
          placeholder={editing ? '留空保持当前上游地址' : 'https://example.com/mcp'}
          className="font-mono text-meta"
          onChange={(event) => onPatch({ url: event.target.value })}
        />
      </FormField>
      <FormField label="允许内网" hint="仅在你明确信任该上游时开启。">
        <div className="flex h-[34px] items-center">
          <Switch
            checked={form.allowPrivate}
            onCheckedChange={(checked) => onPatch({ allowPrivate: checked })}
            aria-label="允许连接内网地址"
          />
        </div>
      </FormField>
      <FormField
        label="请求头"
        error={errors.headers}
        hint="已保存值只显示掩码；留空保持、填写替换、清除删除。"
      >
        <KeyValueEditor
          rows={form.headerRows}
          onChange={(rows) => onPairRows('headers', rows)}
          maxRows={MEMBER_HEADER_MAX}
          keyLabel="请求头"
          valueLabel="值"
          existingMasked
          onReplace={(key) => onRequestReplace('headers', key)}
          onClear={(key) => onRequestClear('headers', key)}
        />
      </FormField>
    </div>
  );
}

export function MemberToggles({
  form,
  onPatch,
  editing,
  initialTransport,
}: {
  form: MemberFormState;
  onPatch: (patch: Partial<MemberFormState>) => void;
  editing: boolean;
  initialTransport?: string;
}) {
  const switched =
    editing && initialTransport && (form.transportTouched || initialTransport !== form.transport);
  return (
    <div className="flex flex-col gap-2.5 rounded-sm border border-border-soft bg-surface-sunken p-3">
      {switched ? (
        <p className="text-meta text-warn">
          传输方式已从 {initialTransport} 切换到 {form.transport}
          ；保存时不提交隐藏字段，请补齐新传输所需配置。
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <span className="text-body text-text">启用该成员</span>
        <Switch
          checked={form.enabled}
          aria-label="启用该成员"
          onCheckedChange={(checked) => onPatch({ enabled: checked })}
        />
      </div>
    </div>
  );
}

export function MemberEditorBody(
  props: MemberFieldProps & { initialTransport?: string; actionError?: string | null },
) {
  return (
    <DialogBody className="flex flex-col gap-3">
      <p className="text-meta text-muted">
        成员只在本聚合内新建，不支持选择已有资源；env/headers 加密保存且不回显。
      </p>
      <MemberIdentityFields {...props} />
      {props.form.transport === 'stdio' ? (
        <MemberStdioFields {...props} />
      ) : (
        <MemberRemoteFields {...props} />
      )}
      <MemberToggles
        form={props.form}
        onPatch={props.onPatch}
        editing={props.editing}
        initialTransport={props.initialTransport}
      />
      {props.actionError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {props.actionError}
        </p>
      ) : null}
    </DialogBody>
  );
}
