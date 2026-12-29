/**
 * 产出导出纯函数与本地下载（Phase 3 批 3，02-ui §4.5 / AC-07）：
 * 文件名清洗（保留字符 / 首尾点空白 / 控制符与 Cf / 64 码点 / 空标题）、三类文件名后缀、
 * 控制字符剥离、UTF-8 128 KiB 上限、Blob 下载与零网络。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exportByteLength,
  exportFileStamp,
  exportFileStem,
  outputExportFileName,
  stripExportControls,
  downloadOutputMarkdown,
  OUTPUT_EXPORT_MAX_BYTES,
} from './output-export';

const STAMP_MS = new Date(2026, 11, 28, 9, 5).getTime();
const STAMP = '20261228-0905';

describe('exportFileStem 文件名清洗', () => {
  it('路径分隔符与 Windows 保留字符替换为 _', () => {
    expect(exportFileStem('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
  });

  it('去首尾点与空白，内部点保留', () => {
    expect(exportFileStem('  ..标题..  ')).toBe('标题');
    expect(exportFileStem('v1.2.3')).toBe('v1.2.3');
    expect(exportFileStem('.bashrc')).toBe('bashrc');
  });

  it('路径穿越形态去掉前导点且不含分隔符', () => {
    const stem = exportFileStem('..\\..\\x');
    expect(stem).not.toContain('/');
    expect(stem).not.toContain('\\');
    expect(stem.startsWith('.')).toBe(false);
    expect(stem.length).toBeGreaterThan(0);
  });

  it('控制符与 Cf（RLO / 零宽）不进入文件名', () => {
    const stem = exportFileStem('报\u202E告\u200B名\u0000');
    expect(stem).toBe('报告名_');
    // eslint-disable-next-line no-control-regex -- 断言文件名不含 C0/C1 与控制格式字符
    expect(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e]/.test(stem)).toBe(false);
  });

  it('HTML 尖括号按保留字符替换，不保留可执行标签形态', () => {
    expect(exportFileStem('<script>')).toBe('_script_');
  });

  it('限 64 码点（含代理对按码点截断）', () => {
    expect(exportFileStem('中'.repeat(65))).toBe('中'.repeat(64));
    expect(exportFileStem('😀'.repeat(65))).toBe('😀'.repeat(64));
  });

  it('空标题 / 纯空白 / 纯点回退「产出」，中文保留', () => {
    expect(exportFileStem('')).toBe('产出');
    expect(exportFileStem('   ')).toBe('产出');
    expect(exportFileStem('...')).toBe('产出');
    expect(exportFileStem('周度 AI 费用报告')).toBe('周度 AI 费用报告');
  });
});

describe('outputExportFileName 三类文件名', () => {
  it('时间戳本地格式 YYYYMMDD-HHmm', () => {
    expect(exportFileStamp(STAMP_MS)).toBe(STAMP);
  });

  it('报表 / 复盘正文 / 复盘取证草稿后缀与时间', () => {
    expect(outputExportFileName('report', '周报', STAMP_MS)).toBe(`周报-${STAMP}.md`);
    expect(outputExportFileName('postmortem_body', '复盘', STAMP_MS)).toBe(`复盘-正文-${STAMP}.md`);
    expect(outputExportFileName('postmortem_draft', '复盘', STAMP_MS)).toBe(
      `复盘-取证草稿-${STAMP}.md`,
    );
  });

  it('时间为空取 now', () => {
    expect(outputExportFileName('report', '周报', null, STAMP_MS)).toBe(`周报-${STAMP}.md`);
    expect(outputExportFileName('report', '周报', undefined, STAMP_MS)).toBe(`周报-${STAMP}.md`);
  });

  it('扩展名固定 .md，标题无法伪装为 html', () => {
    const name = outputExportFileName('report', 'x.html', STAMP_MS);
    expect(name.endsWith('.md')).toBe(true);
    expect(name.endsWith('.html')).toBe(false);
    expect(name).toBe(`x.html-${STAMP}.md`);
  });
});

describe('stripExportControls 与 exportByteLength', () => {
  it('剥除 NUL / CR / BEL / DEL / C1，保留 LF 与 TAB', () => {
    expect(stripExportControls('a\u0000b\rc\nd\te\u000bf\u0007g\u007fh\u0085i\u0008j')).toBe(
      'abc\nd\tefghij',
    );
  });

  it('UTF-8 字节长度按多字节计算', () => {
    expect(exportByteLength('')).toBe(0);
    expect(exportByteLength('abc')).toBe(3);
    expect(exportByteLength('中文')).toBe(6);
    expect(exportByteLength('😀')).toBe(4);
  });
});

interface BlobCapture {
  parts: unknown[];
  options?: BlobPropertyBag;
}

const createObjectURL = vi.fn<() => string>();
const revokeObjectURL = vi.fn();
const fetchMock = vi.fn();
let blobCaptures: BlobCapture[] = [];
let clickedDownload: string | null = null;
let clickedHref: string | null = null;

function installDownloadEnv(): void {
  createObjectURL.mockReset();
  createObjectURL.mockReturnValue('blob:mock-url');
  revokeObjectURL.mockReset();
  fetchMock.mockReset();
  blobCaptures = [];
  clickedDownload = null;
  clickedHref = null;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
  class BlobMock {
    type: string;
    constructor(parts: unknown[], options?: BlobPropertyBag) {
      blobCaptures.push({ parts, options });
      this.type = options?.type ?? '';
    }
  }
  vi.stubGlobal('Blob', BlobMock);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clickedDownload = this.download;
    clickedHref = this.href;
  });
}

describe('downloadOutputMarkdown 本地下载', () => {
  beforeEach(installDownloadEnv);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('成功：清洗文件名、Blob 类型、点击下载、revoke、零网络', () => {
    const result = downloadOutputMarkdown({
      kind: 'report',
      title: '周报 / 2026',
      text: '# 标题\n正文\u0000',
      timeMs: STAMP_MS,
    });
    const fileName = `周报 _ 2026-${STAMP}.md`;
    expect(result).toEqual({ ok: true, fileName });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(blobCaptures).toHaveLength(1);
    expect(blobCaptures[0].options?.type).toBe('text/markdown;charset=utf-8');
    expect(blobCaptures[0].parts).toEqual(['# 标题\n正文']);
    expect(clickedDownload).toBe(fileName);
    expect(clickedHref).toBe('blob:mock-url');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    expect(document.querySelectorAll('a[download]')).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('超 128 KiB 不创建 URL、不点击、不 revoke', () => {
    const tooLarge = 'a'.repeat(OUTPUT_EXPORT_MAX_BYTES + 1);
    const result = downloadOutputMarkdown({
      kind: 'report',
      title: '大文件',
      text: tooLarge,
      timeMs: null,
      now: STAMP_MS,
    });
    expect(result).toEqual({
      ok: false,
      reason: 'too_large',
      fileName: `大文件-${STAMP}.md`,
    });
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(clickedDownload).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('downloadOutputMarkdown 128 KiB 边界', () => {
  beforeEach(installDownloadEnv);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('128 KiB 边界：等长 ASCII / CJK 可导出，多 1 字节不可导出', () => {
    const exactAscii = downloadOutputMarkdown({
      kind: 'report',
      title: '边界',
      text: 'a'.repeat(OUTPUT_EXPORT_MAX_BYTES),
      timeMs: STAMP_MS,
    });
    expect(exactAscii.ok).toBe(true);
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    // 中文字符 3 字节：43690 × 3 = 131070 可导出；43691 × 3 = 131073 超限。
    const exactCjk = downloadOutputMarkdown({
      kind: 'report',
      title: '边界',
      text: '中'.repeat(43690),
      timeMs: STAMP_MS,
    });
    expect(exactCjk.ok).toBe(true);
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    const overCjk = downloadOutputMarkdown({
      kind: 'report',
      title: '边界',
      text: '中'.repeat(43691),
      timeMs: STAMP_MS,
    });
    expect(overCjk).toEqual({ ok: false, reason: 'too_large', fileName: `边界-${STAMP}.md` });
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
