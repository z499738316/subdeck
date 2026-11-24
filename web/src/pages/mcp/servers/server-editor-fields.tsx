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
import {
  MCP_ARGS_MAX,
  MCP_COMMAND_MAX,
  MCP_NAME_MAX,
  MCP_SLUG_MAX,
  MCP_TIMEOUT_MAX,
  MCP_TIMEOUT_MIN,
  MCP_TRANSPORTS,
  type McpTransport,
  type ServerFormState,
} from './server-model';
import type { PairField } from './server-pairs';

export interface EditorFieldProps {
  form: ServerFormState;
  errors: Record<string, string>;
  onPatch: (patch: Partial<ServerFormState>) => void;
  onSlugInput: () => void;
  onNameInput: (name: string) => void;
  onPairRows: (field: PairField, rows: KeyValueRow[]) => void;
  onRequestReplace: (field: PairField, key: string) => void;
  onRequestClear: (field: PairField, key: string) => void;
  editing: boolean;
}

function TransportFields(props: Pick<EditorFieldProps, 'form' | 'errors' | 'onPatch'>) {
  const { form, errors, onPatch } = props;
  return (
    <>
      <FormField label="传输方式" required error={errors.transport}>
        <Select
          value={form.transport}
          onValueChange={(value) => onPatch({ transport: value as McpTransport })}
        >
          <SelectTrigger>
            <SelectValue placeholder="选择传输方式" />
          </SelectTrigger>
          <SelectContent>
            {MCP_TRANSPORTS.map((item) => (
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
        hint={`${MCP_TIMEOUT_MIN}–${MCP_TIMEOUT_MAX} 秒`}
      >
        <Input
          type="number"
          min={MCP_TIMEOUT_MIN}
          max={MCP_TIMEOUT_MAX}
          value={form.timeout}
          onChange={(event) => onPatch({ timeout: event.target.value })}
        />
      </FormField>
    </>
  );
}

export function IdentityFields({
  form,
  errors,
  onPatch,
  onSlugInput,
  onNameInput,
  editing,
}: EditorFieldProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="名称"
        required
        error={errors.name}
        counter={`${form.name.length}/${MCP_NAME_MAX}`}
      >
        <Input
          value={form.name}
          maxLength={MCP_NAME_MAX}
          placeholder="例如：GitHub MCP"
          onChange={(event) => onNameInput(event.target.value)}
        />
      </FormField>
      <FormField
        label="slug"
        error={errors.slug}
        hint={editing ? '公开路径 /mcp/s/<slug>；留空保持当前 slug' : '留空由后端按名称生成'}
        counter={`${form.slug.length}/${MCP_SLUG_MAX}`}
      >
        <Input
          value={form.slug}
          maxLength={MCP_SLUG_MAX}
          spellCheck={false}
          placeholder="小写字母/数字/连字符"
          className="font-mono"
          onChange={(event) => {
            onSlugInput();
            onPatch({ slug: event.target.value });
          }}
        />
      </FormField>
      <TransportFields form={form} errors={errors} onPatch={onPatch} />
    </div>
  );
}

function CommandFields(props: Pick<EditorFieldProps, 'form' | 'errors' | 'onPatch' | 'editing'>) {
  const { form, errors, onPatch, editing } = props;
  return (
    <>
      <FormField
        label="命令"
        required={!editing}
        error={errors.command}
        hint={
          editing ? '留空保持当前命令；仅在需要更换时填写' : '例如：npx、uvx 或可执行文件绝对路径'
        }
        counter={`${form.command.length}/${MCP_COMMAND_MAX}`}
      >
        <Input
          value={form.command}
          maxLength={MCP_COMMAND_MAX}
          spellCheck={false}
          placeholder={editing ? '留空保持当前命令' : 'npx'}
          className="font-mono"
          onChange={(event) => onPatch({ command: event.target.value })}
        />
      </FormField>
      <FormField
        label="cwd"
        error={errors.cwd}
        hint={editing ? '留空保持当前 cwd；必须是绝对路径' : '可选，必须是绝对路径'}
      >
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

export function StdioFields(props: EditorFieldProps) {
  const { form, errors, onPatch, onPairRows, onRequestReplace, onRequestClear, editing } = props;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <CommandFields form={form} errors={errors} onPatch={onPatch} editing={editing} />
      </div>
      <FormField
        label="参数"
        error={errors.args}
        hint={`每行一个，最多 ${MCP_ARGS_MAX} 个，总长度 ≤ 8 KB`}
        counter={`${form.argsText.split('\n').filter(Boolean).length}/${MCP_ARGS_MAX}`}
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
          maxRows={30}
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

export function RemoteFields(props: EditorFieldProps) {
  const { form, errors, onPatch, onPairRows, onRequestReplace, onRequestClear, editing } = props;
  return (
    <div className="flex flex-col gap-3">
      <FormField
        label="上游 URL"
        required={!editing}
        error={errors.url}
        hint={
          editing
            ? '留空保持当前上游地址；仅在需要更换时填写'
            : 'http(s) 或 ws(s)，不允许含账号密码'
        }
      >
        <Input
          value={form.url}
          spellCheck={false}
          placeholder={editing ? '留空保持当前上游地址' : 'https://example.com/mcp'}
          className="font-mono text-meta"
          onChange={(event) => onPatch({ url: event.target.value })}
        />
      </FormField>
      <FormField label="允许内网" hint="仅在你明确信任该上游时开启，可能访问内网地址。">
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
          maxRows={20}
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

export function EditorToggles({
  form,
  onPatch,
  editing,
  initialTransport,
}: {
  form: ServerFormState;
  onPatch: (patch: Partial<ServerFormState>) => void;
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
          ；保存时将不提交隐藏字段，请补齐新传输所需配置。
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <span className="text-body text-text">启用该 MCP</span>
        <Switch
          checked={form.enabled}
          onCheckedChange={(checked) => onPatch({ enabled: checked })}
          aria-label="启用该 MCP"
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-body text-text">开启直连网关</span>
        <Switch
          checked={form.directEnabled}
          onCheckedChange={(checked) => onPatch({ directEnabled: checked })}
          aria-label="开启直连网关"
        />
      </div>
    </div>
  );
}

export function ServerEditorBody({
  actionError,
  initialTransport,
  ...props
}: EditorFieldProps & { actionError: string | null; initialTransport?: string }) {
  const { form } = props;
  return (
    <DialogBody className="flex flex-col gap-4">
      {actionError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {actionError}
        </p>
      ) : null}
      <IdentityFields {...props} />
      {form.transport === 'stdio' ? <StdioFields {...props} /> : <RemoteFields {...props} />}
      <EditorToggles
        form={form}
        onPatch={props.onPatch}
        editing={props.editing}
        initialTransport={initialTransport}
      />
    </DialogBody>
  );
}
