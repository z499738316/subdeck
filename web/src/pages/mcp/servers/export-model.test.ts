import { describe, expect, it } from 'vitest';
import {
  exportEndpointUrl,
  exportPreview,
  exportWarnings,
  plaintextExportNotice,
  MCP_EXPORT_FORMATS,
  type ExportResult,
} from '@/components/mcp/export-model';
import { buildExportParams, exportFileName } from '@/components/mcp/endpoint';

const result: ExportResult = {
  target: 'resource',
  id: 2,
  format: 'claude',
  plaintext: false,
  publicUrlAvailable: false,
  warning: { code: 'public_url_unavailable', message: '相对地址' },
  serverCount: 1,
  variables: [
    {
      name: 'SUB_DECK_MCP_GITHUB_TOKEN',
      key: 'GITHUB_TOKEN',
      kind: 'env',
      serverId: 2,
      serverName: 'GitHub MCP',
    },
  ],
  warnings: [{ code: 'endpoint_disabled', message: '该资源未开启直连' }],
  content: {
    mcpServers: {
      github: {
        type: 'stdio',
        command: 'npx',
        env: { GITHUB_TOKEN: '${SUB_DECK_MCP_GITHUB_TOKEN}' },
      },
      remote: { type: 'http', url: 'https://example.com/mcp' },
    },
  },
};

describe('export model', () => {
  it('lists only the backend-supported formats', () => {
    expect(MCP_EXPORT_FORMATS.map((item) => item.value)).toEqual(['claude', 'ccswitch']);
  });

  it('renders JSON preview from content without persisting anything', () => {
    const preview = exportPreview(result);
    expect(preview).toContain('"mcpServers"');
    expect(preview).toContain('${SUB_DECK_MCP_GITHUB_TOKEN}');
    expect(exportPreview(undefined)).toBe('');
  });

  it('extracts the first endpoint URL and ignores stdio entries', () => {
    expect(exportEndpointUrl(result)).toBe('https://example.com/mcp');
    expect(exportEndpointUrl(undefined)).toBe('');
  });

  it('merges and dedupes warnings', () => {
    expect(exportWarnings(result)).toEqual([
      '相对地址',
      '该资源未开启直连',
      '无法生成绝对地址，已使用相对路径；请配置对外地址或通过域名访问',
    ]);
    const duplicated = exportWarnings({
      ...result,
      warning: { code: 'endpoint_disabled', message: '该资源未开启直连' },
    });
    expect(duplicated.filter((item) => item === '该资源未开启直连')).toHaveLength(1);
    const objectWarning = exportWarnings({
      ...result,
      warning: { code: 'public_url_unavailable', message: '无法生成绝对地址' },
    });
    expect(objectWarning[0]).toBe('无法生成绝对地址');
    expect(objectWarning.join(' ')).not.toContain('[object Object]');
    expect(plaintextExportNotice()).toContain('env/headers');
  });
});

describe('export params and filename', () => {
  it('adds plaintext confirmation params only for plaintext', () => {
    expect(buildExportParams({ type: 'server', id: 2, name: 'x' }, 'claude', false)).toEqual({
      target: 'resource',
      id: 2,
      format: 'claude',
    });
    expect(buildExportParams({ type: 'aggregation', id: 9, name: 'a' }, 'ccswitch', true)).toEqual({
      target: 'aggregation',
      id: 9,
      format: 'ccswitch',
      plaintext: 1,
      confirm: 1,
    });
  });

  it('builds a safe filename without tokens or URLs', () => {
    expect(exportFileName({ type: 'server', id: 1, name: 'GitHub / MCP' }, 'claude')).toBe(
      'GitHub-MCP-claude.json',
    );
    expect(exportFileName({ type: 'aggregation', id: 1, name: '' }, 'ccswitch')).toBe(
      'aggregation-ccswitch.json',
    );
  });
});
