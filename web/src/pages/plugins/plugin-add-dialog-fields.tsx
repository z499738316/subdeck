import { Upload } from 'lucide-react';
import { formatBytes } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { validateFile, type AddDialogState, type AddSourceTab } from './plugin-add-dialog-model';

const ACCEPT = '.zip,.tar,.tar.gz,.tgz,application/zip,application/gzip,application/x-tar';

function SourceTabs({
  tab,
  onChange,
}: {
  tab: AddSourceTab;
  onChange: (next: AddSourceTab) => void;
}) {
  return (
    <div role="group" aria-label="插件来源" className="flex gap-2">
      <Button
        variant={tab === 'git' ? 'primary' : 'secondary'}
        size="sm"
        onClick={() => onChange('git')}
      >
        Git 仓库
      </Button>
      <Button
        variant={tab === 'upload' ? 'primary' : 'secondary'}
        size="sm"
        onClick={() => onChange('upload')}
      >
        上传插件包
      </Button>
    </div>
  );
}

function GitFields({
  repoUrl,
  onRepoUrl,
  repoPath,
  onRepoPath,
  refValue,
  onRef,
  errors,
}: {
  repoUrl: string;
  onRepoUrl: (value: string) => void;
  repoPath: string;
  onRepoPath: (value: string) => void;
  refValue: string;
  onRef: (value: string) => void;
  errors: Record<string, string>;
}) {
  return (
    <>
      <FormField
        label="仓库地址"
        required
        error={errors.repoUrl}
        hint="仅 GitHub / Gitee 公开 HTTPS 仓库"
      >
        <Input
          type="url"
          data-testid="plugin-repo-url"
          placeholder="https://github.com/org/repo"
          value={repoUrl}
          onChange={(event) => onRepoUrl(event.target.value)}
        />
      </FormField>
      <FormField label="仓库内路径" error={errors.path} hint="留空为仓库根目录">
        <Input
          data-testid="plugin-repo-path"
          placeholder="plugins/<id>"
          value={repoPath}
          onChange={(event) => onRepoPath(event.target.value)}
        />
      </FormField>
      <FormField
        label="分支 / Tag / Commit"
        error={errors.ref}
        hint="留空用默认分支；推荐 Tag 或 Commit"
      >
        <Input
          data-testid="plugin-repo-ref"
          placeholder="默认分支"
          value={refValue}
          onChange={(event) => onRef(event.target.value)}
        />
      </FormField>
    </>
  );
}

function UploadField({
  file,
  onFile,
  error,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
  error?: string;
}) {
  return (
    <FormField label="插件包" required error={error} hint="支持 zip / tar / tar.gz / tgz，≤20 MiB">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="md" asChild>
          <label>
            <Upload aria-hidden className="size-4" />
            {file ? '更换文件' : '选择文件'}
            <input
              type="file"
              className="sr-only"
              accept={ACCEPT}
              data-testid="plugin-upload-input"
              onChange={(event) => onFile(event.target.files?.[0] || null)}
            />
          </label>
        </Button>
        {file ? (
          <span className="min-w-0 truncate text-label text-text-soft">
            {file.name} · {formatBytes(file.size)}
          </span>
        ) : null}
      </div>
    </FormField>
  );
}

function AddSourceFields({
  state,
  onTab,
}: {
  state: AddDialogState;
  onTab: (next: AddSourceTab) => void;
}) {
  return (
    <>
      <SourceTabs tab={state.tab} onChange={onTab} />
      {state.tab === 'git' ? (
        <GitFields
          repoUrl={state.repoUrl}
          onRepoUrl={(value) => {
            state.setRepoUrl(value);
            state.setPreview(null);
          }}
          repoPath={state.repoPath}
          onRepoPath={(value) => {
            state.setRepoPath(value);
            state.setPreview(null);
          }}
          refValue={state.refValue}
          onRef={(value) => {
            state.setRefValue(value);
            state.setPreview(null);
          }}
          errors={{}}
        />
      ) : (
        <UploadField
          file={state.file}
          error={state.fileError || undefined}
          onFile={(next) => {
            if (next) {
              const error = validateFile(next);
              state.setFileError(error);
              if (error) return;
            }
            state.setFile(next);
            state.setPreview(null);
          }}
        />
      )}
    </>
  );
}

export { SourceTabs, GitFields, UploadField, AddSourceFields };
export {
  PreviewPermissions,
  PreviewInfo,
  UpgradeFields,
  ProgressPanel,
  ErrorPanel,
} from './plugin-add-preview-fields';
