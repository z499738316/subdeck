import { describe, expect, it } from 'vitest';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import {
  detailSourceText,
  errorLabel,
  filterPlugins,
  fullPermissionSummary,
  permissionViews,
  pluginCounts,
  previewCompatibilityText,
  PUBLIC_HTTP_RISK_TEXT,
  PUBLIC_HTTP_SUMMARY,
  shortPermissionSummary,
  stageLabel,
  statusLabel,
  statusTone,
  typeLabel,
} from './plugin-ui-model';

const baseItem: PluginHostSummary = {
  id: 'demo',
  name: '演示插件',
  displayName: null,
  version: '1.0.0',
  type: 'utility',
  description: 'demo desc',
  menu: null,
  permissions: { network: [], allowPrivateNetwork: false, hostApi: [], publicHttp: false },
  enabled: true,
  status: 'running',
  healthAt: null,
  lastError: null,
  updateAvailable: false,
  needsConfig: false,
  sourceKind: 'upload',
  autoUpdate: false,
  autoRestart: false,
  operation: null,
  previousVersion: null,
  hasUi: false,
  dataVersion: 1,
  configReload: 'restart',
  installedAt: 't',
  updatedAt: 't',
};

describe('插件界面文案：基础标签', () => {
  it('状态/类型/阶段/错误码中文标签与兜底', () => {
    expect(statusLabel('running')).toBe('运行中');
    expect(statusLabel('error')).toBe('异常');
    expect(statusLabel('unknown')).toBe('已停止');
    expect(statusTone('running')).toBe('success');
    expect(statusTone('error')).toBe('danger');
    expect(statusTone('updating')).toBe('info');
    expect(typeLabel('connector')).toBe('连接器');
    expect(typeLabel('ai-adapter')).toBe('AI 适配器');
    expect(stageLabel('dependencies')).toBe('依赖安装');
    expect(stageLabel(null)).toBe('处理中');
    expect(errorLabel('revision_conflict')).toBe('数据已被修改，请重试');
    expect(errorLabel('mystery')).toBe('操作失败');
  });
});

describe('插件界面文案：权限与预览', () => {
  it('权限视图/摘要：合并读写、通配告警与全量标签', () => {
    const perms = {
      network: ['*.example.com', 'api.example.org'],
      allowPrivateNetwork: true,
      hostApi: ['config.read', 'subscriptions.read', 'subscriptions.write', 'log.write'],
    } as never;
    const views = permissionViews(perms);
    expect(views.map((item) => item.key)).toEqual([
      'network',
      'allowPrivateNetwork',
      'config.read',
      'subscriptions',
      'log.write',
    ]);
    expect(views[0].warn).toBe(true);
    expect(shortPermissionSummary(perms)).toBe('网络 · 内网 +3');
    expect(fullPermissionSummary(perms)).toContain('代理订阅读写');
    expect(
      fullPermissionSummary({ network: [], allowPrivateNetwork: false, hostApi: [] } as never),
    ).toBe('无');
    expect(
      shortPermissionSummary({ network: [], allowPrivateNetwork: false, hostApi: [] } as never),
    ).toBe('无');
  });

  it('预览兼容性与详情来源文案', () => {
    expect(
      previewCompatibilityText({
        compatibility: { constraint: '>=4.24.0', currentVersion: '4.24.0' },
      } as never),
    ).toBe('兼容当前 Subdeck');
    expect(
      previewCompatibilityText({
        compatibility: { constraint: '>=9.0.0', currentVersion: '4.24.0' },
      } as never),
    ).toBe('兼容 Subdeck >=9.0.0');
    expect(
      detailSourceText({ source: { sourceKind: 'upload', archiveSha256: 'abc' } } as never),
    ).toBe('包 SHA-256 abc');
    expect(
      detailSourceText({
        source: { sourceKind: 'git', path: 'plugins/demo', ref: 'main', commit: 'c1' },
      } as never),
    ).toBe('路径 plugins/demo @ main · commit c1');
    expect(detailSourceText({ source: { sourceKind: 'git', commit: 'c2' } } as never)).toBe(
      '路径 / @ 默认分支 · commit c2',
    );
  });
});

describe('插件筛选与计数', () => {
  it('筛选/计数：状态、可升级、异常、关键词与不稳定状态', () => {
    const items = [
      { ...baseItem, id: 'a', name: 'Alpha', description: 'one', status: 'running' },
      { ...baseItem, id: 'b', name: 'Beta', description: 'two', status: 'stopped' },
      { ...baseItem, id: 'c', name: 'Gamma', status: 'error', updateAvailable: true },
      { ...baseItem, id: 'd', name: 'Delta', status: 'updating', description: 'alpha-like' },
    ] as PluginHostSummary[];
    expect(pluginCounts(items)).toEqual({ all: 4, running: 1, stopped: 1, updatable: 1, error: 1 });
    expect(filterPlugins(items, 'all', '').length).toBe(4);
    expect(filterPlugins(items, 'all', 'alpha').map((i) => i.id)).toEqual(['a', 'd']);
    expect(filterPlugins(items, 'running', '').map((i) => i.id)).toEqual(['a']);
    expect(filterPlugins(items, 'stopped', '').map((i) => i.id)).toEqual(['b']);
    expect(filterPlugins(items, 'error', '').map((i) => i.id)).toEqual(['c']);
    expect(filterPlugins(items, 'updatable', '').map((i) => i.id)).toEqual(['c']);
    expect(filterPlugins(items, 'stopped', 'alpha').length).toBe(0);
  });
});

describe('代理订阅内容写权限与新增错误码文案', () => {
  it('read / write / content.write 文案、短标签、warn 与错误码', () => {
    const contentOnly = {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['subscriptions.content.write'],
    } as never;
    expect(permissionViews(contentOnly)).toEqual([
      {
        key: 'subscriptions.content.write',
        label: '写入代理订阅内容与来源',
        shortLabel: '订阅内容',
        detail: '可修改公开订阅输出，请确认插件可信',
        warn: true,
      },
    ]);
    expect(shortPermissionSummary(contentOnly)).toBe('订阅内容');
    expect(fullPermissionSummary(contentOnly)).toBe('写入代理订阅内容与来源');
    const writeOnly = {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['subscriptions.write'],
    } as never;
    expect(permissionViews(writeOnly)).toEqual([
      {
        key: 'subscriptions.write',
        label: '写入代理订阅元数据',
        shortLabel: '订阅元数据',
      },
    ]);
    const readWrite = {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['subscriptions.read', 'subscriptions.write'],
    } as never;
    expect(permissionViews(readWrite)).toEqual([
      { key: 'subscriptions', label: '代理订阅读写（元数据）', shortLabel: '订阅' },
    ]);
    const all = {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['subscriptions.read', 'subscriptions.write', 'subscriptions.content.write'],
    } as never;
    expect(permissionViews(all).map((item) => item.shortLabel)).toEqual(['订阅', '订阅内容']);
    expect(errorLabel('already_exists')).toBe('订阅名称已存在');
    expect(errorLabel('engine_unavailable')).toBe('订阅引擎不可用');
  });
});

describe('公共 HTTP 路由权限文案与多权限摘要', () => {
  it('publicHttp 视图/短标签/风险/全量摘要与多权限不被截断', () => {
    const perms = {
      network: ['example.com'],
      allowPrivateNetwork: true,
      hostApi: ['config.read'],
      publicHttp: true,
    } as never;
    const views = permissionViews(perms);
    expect(views[0]).toEqual({
      key: 'publicHttp',
      label: '公共 HTTP 路由',
      shortLabel: '公共路由',
      detail: '允许通过 /plugin-http/<id>/* 对外提供 HTTP 接口，请确认插件自管鉴权',
      warn: true,
    });
    expect(shortPermissionSummary(perms)).toBe('公共路由 · 网络 +2');
    expect(fullPermissionSummary(perms)).toContain('公共 HTTP 路由');
    expect(PUBLIC_HTTP_RISK_TEXT).toBe(
      '包含公共 HTTP 路由权限，插件将对外暴露 /plugin-http/<id>/*，请确认插件自管认证与限流。',
    );
    expect(PUBLIC_HTTP_SUMMARY.shortLabel).toBe('公共路由');
    expect(PUBLIC_HTTP_SUMMARY.warn).toBe(true);
  });
});
