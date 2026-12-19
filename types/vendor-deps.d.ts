/*
 * 本地类型补丁：A1（P0 自研轮子替换）新增运行时依赖中上游未自带 TypeScript 声明的包。
 * 只声明实际使用的成员；均无 `any` 与 TS 压制指令（backend-typecheck-pilot 校验）。
 * 维护口径：升级依赖后复核导出形状；上游自带声明后删除对应 declare module。
 */

declare module 'semver' {
  export function valid(version: string): string | null;
  export function compare(left: string, right: string): number;
  export function satisfies(version: string, range: string): boolean;
}

declare module 'ssri' {
  export interface Hash {
    algorithm: string;
    digest: string;
    options?: string[];
  }
  export interface Integrity {
    [algorithm: string]: Hash[];
  }
  export interface ParserOptions {
    single?: boolean;
    strict?: boolean;
    algorithms?: string[];
  }
  export function parse(sri: string, options?: ParserOptions): Integrity | Hash;
  export function stringify(sri: Integrity | Hash | string): string;
}

declare module 'npm-package-arg' {
  export interface Result {
    name: string;
    rawSpec: string;
    fetchSpec: string | null;
    type: string;
    raw: string;
    scope?: string;
  }
  export function resolve(name: string, spec: string): Result;
}

declare module 'yauzl' {
  export interface Entry {
    versionMadeBy: number;
    versionNeededToExtract: number;
    generalPurposeBitFlag: number;
    compressionMethod: number;
    crc32: number;
    compressedSize: number;
    uncompressedSize: number;
    fileNameLength: number;
    extraFieldLength: number;
    fileCommentLength: number;
    externalFileAttributes: number;
    relativeOffsetOfLocalHeader: number;
    fileNameRaw: Buffer;
    extraFieldRaw: Buffer;
    fileCommentRaw: Buffer;
    fileName: Buffer | string;
    extraFields?: Array<{ id: number; data: Buffer }>;
  }
  export interface ZipFile {
    entryCount: number;
    comment: Buffer | string;
    readEntry(): void;
    eachEntry(): AsyncIterableIterator<Entry>;
    openReadStream(
      entry: Entry,
      callback: (err: Error | null, stream?: NodeJS.ReadableStream) => void,
    ): void;
    openReadStreamPromise(entry: Entry): Promise<NodeJS.ReadableStream>;
    close(): void;
    isOpen: boolean;
  }
  export interface Options {
    lazyEntries?: boolean;
    decodeStrings?: boolean;
    validateEntrySizes?: boolean;
    strictFileNames?: boolean;
    autoClose?: boolean;
  }
  export function fromBufferPromise(buffer: Buffer, options?: Options): Promise<ZipFile>;
}

declare module 'he' {
  export interface DecodeOptions {
    isAttributeValue?: boolean;
    strict?: boolean;
  }
  export function decode(html: string, options?: DecodeOptions): string;
}

declare module 'proxy-addr' {
  export interface ProxyRequest {
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string } | null;
    connection?: { remoteAddress?: string };
  }
  type TrustEntry = string;
  type TrustFunction = (address: string, index: number) => boolean;
  type Trust = TrustEntry[] | TrustFunction;
  interface ProxyAddr {
    (req: ProxyRequest, trust: Trust): string;
    compile(trust: TrustEntry[] | string): TrustFunction;
  }
  const proxyaddr: ProxyAddr;
  export default proxyaddr;
}
