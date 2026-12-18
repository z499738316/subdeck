import { formatBytes } from '@/lib/format';
import { FormField } from '@/components/common/form-field';
import { Textarea } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Upload } from 'lucide-react';
import type { PackageFileMeta, PackageFileState } from './plugin-package-file';
import type { PackageInspection } from './plugin-model';

function PackageFileRow({
  fileMeta,
  fileError,
  fileInputRef,
  onChooseFile,
  onFileChange,
  disabled,
}: {
  fileMeta: PackageFileMeta | null;
  fileError: string | null;
  fileInputRef: PackageFileState['fileInputRef'];
  onChooseFile: () => void;
  onFileChange: PackageFileState['onFileChange'];
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onChooseFile}
          disabled={disabled}
          data-testid="action-choose-plugin-file"
        >
          <Upload aria-hidden className="size-3.5" />
          选择文件
        </Button>
        <span className="text-meta text-muted">选择 .json 文件，或在下方粘贴包内容</span>
        {fileMeta ? (
          <span className="break-all font-mono text-meta text-text-soft">
            文件：{fileMeta.name}（{formatBytes(fileMeta.size)}）
          </span>
        ) : null}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        tabIndex={-1}
        data-testid="plugin-package-file-input"
        onChange={onFileChange}
      />
      {fileError ? (
        <p role="alert" className="text-meta text-danger">
          {fileError}
        </p>
      ) : null}
    </div>
  );
}

export function PluginPackageField({
  text,
  onTextChange,
  fileMeta,
  fileError,
  fileInputRef,
  onChooseFile,
  onFileChange,
  preflight,
  disabled,
}: {
  text: string;
  onTextChange: (value: string) => void;
  fileMeta: PackageFileMeta | null;
  fileError: string | null;
  fileInputRef: PackageFileState['fileInputRef'];
  onChooseFile: () => void;
  onFileChange: PackageFileState['onFileChange'];
  preflight: PackageInspection;
  disabled?: boolean;
}) {
  const fieldError =
    preflight.state === 'too-large' ||
    preflight.state === 'invalid-json' ||
    preflight.state === 'missing-manifest'
      ? preflight.error
      : null;
  return (
    <div className="flex flex-col gap-2">
      <PackageFileRow
        fileMeta={fileMeta}
        fileError={fileError}
        fileInputRef={fileInputRef}
        onChooseFile={onChooseFile}
        onFileChange={onFileChange}
        disabled={disabled}
      />
      <FormField
        label="插件包（JSON）"
        htmlFor="plugin-package"
        hint="≤1 MiB；仅含 manifest、source"
        counter={formatBytes(preflight.bytes)}
        error={fieldError}
      >
        <Textarea
          id="plugin-package"
          data-testid="field-plugin-package"
          className="min-h-[160px] font-mono text-meta max-md:min-h-[140px]"
          spellCheck={false}
          autoCapitalize="off"
          value={text}
          onChange={(event) => onTextChange(event.target.value)}
        />
      </FormField>
    </div>
  );
}
