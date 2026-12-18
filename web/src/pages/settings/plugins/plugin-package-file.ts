import { useRef, useState, type ChangeEvent, type RefObject } from 'react';
import { FILE_READ_ERROR, FILE_TOO_LARGE_ERROR, PLUGIN_PACKAGE_MAX_BYTES } from './plugin-model';

export interface PackageFileMeta {
  name: string;
  size: number;
}

async function readPackageFile(
  file: File,
  onLoaded: (content: string) => void,
  onFailed: () => void,
): Promise<void> {
  try {
    const content = await file.text();
    onLoaded(content);
  } catch {
    onFailed();
  }
}

export interface PackageFileState {
  fileMeta: PackageFileMeta | null;
  fileError: string | null;
  fileInputRef: RefObject<HTMLInputElement | null>;
  chooseFile: () => void;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  resetFile: () => void;
}

export function usePackageFile({
  onContent,
  onClearContent,
  onChange,
}: {
  onContent: (content: string) => void;
  onClearContent: () => void;
  onChange?: () => void;
}): PackageFileState {
  const [fileMeta, setFileMeta] = useState<PackageFileMeta | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = '';
    if (!file) return;
    if (file.size > PLUGIN_PACKAGE_MAX_BYTES) {
      onClearContent();
      setFileMeta(null);
      setFileError(FILE_TOO_LARGE_ERROR);
      onChange?.();
      return;
    }
    void readPackageFile(
      file,
      (content) => {
        onContent(content);
        setFileMeta({ name: file.name, size: file.size });
        setFileError(null);
        onChange?.();
      },
      () => {
        setFileMeta(null);
        setFileError(FILE_READ_ERROR);
      },
    );
  };

  return {
    fileMeta,
    fileError,
    fileInputRef,
    chooseFile: () => fileInputRef.current?.click(),
    onFileChange,
    resetFile: () => {
      setFileMeta(null);
      setFileError(null);
    },
  };
}
