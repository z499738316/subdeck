import { describe, expect, it } from 'vitest';
import type { McpServer, McpServerListResponse } from '@/lib/api-types';
import {
  buildServerPayload,
  checkResultToast,
  filterServers,
  healthLamp,
  initServerForm,
  mcpServerParts,
  parseArgs,
  serverStatus,
  slugifyMcpName,
  validateMcpSlug,
  type ServerFormState,
} from './server-model';
import { clearPair, markPairReplacing } from './server-pairs';

function makeServer(partial: Partial<McpServer> = {}): McpServer {
  return {
    id: 2,
    name: 'GitHub MCP',
    slug: 'github-mcp',
    builtin: false,
    locked: false,
    transport: 'stdio',
    directPath: '/mcp/s/github-mcp',
    directEnabled: true,
    enabled: true,
    allowPrivate: false,
    toolCount: 3,
    tokenCount: 1,
    activeTokenCount: 1,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    health: { status: 'on', lastCheckAt: '', lastError: '' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

function newForm(patch: Partial<ServerFormState> = {}): ServerFormState {
  return { ...initServerForm(null), ...patch };
}

describe('slug helpers', () => {
  it('derives a conservative slug and leaves non-ASCII names empty', () => {
    expect(slugifyMcpName('GitHub MCP !!')).toBe('github-mcp');
    expect(slugifyMcpName('  中文名  ')).toBe('');
    expect(slugifyMcpName('a'.repeat(80))).toHaveLength(56);
  });

  it('validates slug syntax and reserved words', () => {
    expect(validateMcpSlug('')).toBeNull();
    expect(validateMcpSlug('github-mcp')).toBeNull();
    expect(validateMcpSlug('api')).toContain('保留字');
    expect(validateMcpSlug('Bad_Slug')).toContain('slug');
    expect(validateMcpSlug('-bad')).toContain('首尾');
    expect(validateMcpSlug('a'.repeat(57))).toContain('56');
  });
});

describe('server form payload', () => {
  it('creates a stdio server with command, args and env', () => {
    const form = newForm({
      name: ' GitHub ',
      transport: 'stdio',
      command: 'npx',
      argsText: '-y\nserver-github\n\n',
      envRows: [{ key: 'GITHUB_TOKEN', value: 'secret' }],
    });
    const { payload, errors } = buildServerPayload(form, null);
    expect(errors).toEqual({});
    expect(payload.name).toBe('GitHub');
    expect(payload.command).toBe('npx');
    expect(payload.args).toEqual(['-y', 'server-github']);
    expect(payload.env).toEqual([{ key: 'GITHUB_TOKEN', value: 'secret' }]);
    expect(payload.transport).toBe('stdio');
  });

  it('rejects blank command, bad timeout and invalid env for new servers', () => {
    const form = newForm({
      name: '',
      command: '',
      timeout: '999',
      envRows: [{ key: 'BAD KEY', value: 'x' }],
    });
    const { errors } = buildServerPayload(form, null);
    expect(errors.name).toContain('名称');
    expect(errors.command).toContain('命令');
    expect(errors.timeout).toContain('超时');
    expect(errors.env).toContain('格式');
  });
});

describe('server form payload · env tri-state', () => {
  it('keeps, replaces and clears existing env values with tri-state payload', () => {
    const server = makeServer({ envKeys: ['KEEP', 'REPLACE', 'CLEAR'] });
    let form = initServerForm(server);
    form = markPairReplacing(form, 'env', 'REPLACE');
    form = {
      ...form,
      envRows: form.envRows.map((row) =>
        row.key === 'REPLACE' ? { ...row, value: 'new-value' } : row,
      ),
    };
    form = clearPair(form, 'env', 'CLEAR');
    const { payload, errors } = buildServerPayload(form, server);
    expect(errors).toEqual({});
    expect(payload.env).toEqual([
      { key: 'KEEP' },
      { key: 'REPLACE', value: 'new-value' },
      { key: 'CLEAR', remove: true },
    ]);
    expect(payload).not.toHaveProperty('command');
    expect(payload).not.toHaveProperty('url');
  });
});

describe('server form payload · transport switches', () => {
  it('requires a fresh URL and command after transport switches', () => {
    const server = makeServer({ transport: 'stdio' });
    const form = initServerForm(server);
    form.transport = 'http';
    form.transportTouched = true;
    const remote = buildServerPayload(form, server);
    expect(remote.errors.url).toContain('URL');
    form.url = 'https://example.com/mcp';
    form.allowPrivate = true;
    const ok = buildServerPayload(form, server);
    expect(ok.errors).toEqual({});
    expect(ok.payload.url).toBe('https://example.com/mcp');
    expect(ok.payload.allowPrivate).toBe(true);
    form.transport = 'stdio';
    const stdio = buildServerPayload(form, server);
    expect(stdio.errors.command).toContain('命令');
  });

  it('enforces ws scheme and flags slug changes', () => {
    const server = makeServer({ transport: 'http', slug: 'old-slug' });
    const form = initServerForm(server);
    form.transport = 'ws';
    form.url = 'https://example.com/mcp';
    expect(buildServerPayload(form, server).errors.url).toContain('ws');
    form.url = 'wss://example.com/mcp';
    form.slug = 'new-slug';
    const result = buildServerPayload(form, server);
    expect(result.errors).toEqual({});
    expect(result.slugChanged).toBe(true);
  });

  it('ignores blank rows and rejects duplicate headers case-insensitively', () => {
    const form = newForm({
      name: 'remote',
      transport: 'http',
      url: 'https://example.com/mcp',
      headerRows: [
        { key: 'Authorization', value: 'a' },
        { key: 'authorization', value: 'b' },
      ],
    });
    const result = buildServerPayload(form, null);
    expect(result.errors.headers).toContain('重复');
  });
});

describe('parsing, filtering and status', () => {
  it('parses one argument per line and trims blank lines', () => {
    expect(parseArgs(' -y \n\n server \n')).toEqual(['-y', 'server']);
  });

  it('counts builtin plus external from the same list payload', () => {
    const builtin = makeServer({
      id: 0,
      name: 'subdeck',
      slug: 'subdeck',
      builtin: true,
      locked: true,
    });
    const external = makeServer();
    const base: Omit<McpServerListResponse, 'items'> = {
      baseUrl: '',
      urlSource: 'setting',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
      builtin,
    };
    const withBuiltin = mcpServerParts({ ...base, items: [builtin, external] });
    expect(withBuiltin.builtin).toBe(builtin);
    expect(withBuiltin.external).toEqual([external]);
    expect(withBuiltin.total).toBe(2);

    // 兼容内置单列返回：items 只含外部时仍计入内置。
    const builtinSeparate = mcpServerParts({ ...base, items: [external] });
    expect(builtinSeparate.external).toEqual([external]);
    expect(builtinSeparate.total).toBe(2);

    expect(mcpServerParts(undefined)).toEqual({ builtin: undefined, external: [], total: 0 });
  });

  it('filters external servers by name or slug', () => {
    const servers = [makeServer(), makeServer({ id: 3, name: '天气 MCP', slug: 'weather' })];
    expect(filterServers(servers, 'github')).toHaveLength(1);
    expect(filterServers(servers, 'WEATHER')).toHaveLength(1);
    expect(filterServers(servers, '  ')).toHaveLength(2);
    expect(filterServers(servers, 'none')).toHaveLength(0);
  });

  it('maps endpoint status and health lamps', () => {
    expect(serverStatus(makeServer()).label).toBe('可用');
    expect(serverStatus(makeServer({ directEnabled: false })).label).toBe('直连未开启');
    expect(serverStatus(makeServer({ enabled: false })).label).toBe('已停用');
    expect(healthLamp('on')).toBe('ok');
    expect(healthLamp('bad')).toBe('error');
    expect(healthLamp('unknown')).toBe('idle');
    expect(checkResultToast({ status: 'on', toolCount: 8, httpStatus: 200 }).kind).toBe('success');
    expect(checkResultToast({ status: 'warn', error: 'limit' }).kind).toBe('warn');
    expect(checkResultToast({ status: 'bad', error: 'boom' }).kind).toBe('error');
  });
});
