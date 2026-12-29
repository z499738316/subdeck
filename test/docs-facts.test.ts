/*
 * A 批文档事实回归（F6/F13/F17）：只读 package.json 与 current 文档做静态断言。
 * 纯 node:fs，不依赖 dist/构建产物，不访问网络。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string };
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('F17 镜像版本：README 与英文部署文档跟随 package.json', () => {
  const version = escapeRe(pkg.version);
  const readme = read('README.md');
  const deployment = read('docs/en/deployment.md');
  assert.match(
    readme,
    new RegExp(`Docker Hub \`z499738316/subdeck\`（\`${version}\` / \`latest\`）`),
  );
  assert.match(
    deployment,
    new RegExp(`Docker Hub \`z499738316/subdeck\` \\(\`${version}\` / \`latest\`\\)`),
  );
  assert.doesNotMatch(readme, /4\.20\.0/, 'README.md 仍残留旧镜像版本 4.20.0');
  assert.doesNotMatch(deployment, /4\.20\.0/, 'docs/en/deployment.md 仍残留旧镜像版本 4.20.0');
});

test('F17 usage：聚合类型、主题、来源同步、TVBox 远程源与状态页路径', () => {
  const usage = read('docs/usage.md');

  assert.match(usage, /聚合配置（七种类型）/);
  assert.doesNotMatch(usage, /聚合配置（六种类型）/);
  assert.match(usage, /6 类：规则 \/ TVBox \/ 书源 \/ AI 聚合 \/ 整包配置 \/ 文件/);

  assert.match(usage, /深色为 Graphite Cyan，浅色为 Steel Cyan/);
  assert.doesNotMatch(usage, /石墨黑 \+ 铜色/);
  assert.doesNotMatch(usage, /钢蓝冷雾/);
  assert.match(usage, /主题切换与账号菜单在顶栏/);
  assert.match(usage, /设置页「外观与安全」/);
  assert.doesNotMatch(usage, /外观与登录/);

  assert.match(usage, /「同步」或「资源设置」中的「立即同步」/);
  assert.match(usage, /生成新版本并立即生效/);
  assert.doesNotMatch(usage, /内容只写入编辑器/);
  assert.doesNotMatch(usage, /仍需点击「保存」才会发布/);
  assert.doesNotMatch(usage, /编辑器顶部的「更新来源」/);

  assert.match(usage, /编辑器直接维护远程源/);
  assert.match(usage, /名称 \/ URL \/ 启用，最多 20 个/);
  assert.match(usage, /远程源与下方勾选的本机 TVBox 资源并存/);
  assert.doesNotMatch(usage, /新建和编辑界面不再提供远程地址输入/);
  assert.doesNotMatch(usage, /仅用于兼容已有聚合，新配置保持为空/);

  assert.match(usage, /现行公开路径为 `\/status\/<slug>`/);
  assert.match(usage, /旧 `\/status-page` 前缀/);
  assert.doesNotMatch(usage, /旧 `\/status\/<slug>` 返回 404/);
});

test('F17 usage：通知事件、订阅访问密钥与备份恢复说明', () => {
  const usage = read('docs/usage.md');

  assert.match(usage, /「触发事件」共 20 项/);
  assert.doesNotMatch(usage, /「触发事件」共 19 项/);
  assert.match(usage, /来源与订阅.*AI、MCP 与 TVBox.*服务、主机与到期.*备份/);

  assert.match(usage, /访问密钥长度为 16–128 个字符/);
  assert.match(usage, /保存后(?:页面)?仅显示掩码/);
  assert.match(usage, /保存前复制保存|先复制保存/);
  assert.match(usage, /丢失只能重新生成并保存/);
  assert.doesNotMatch(usage, /(^|[^0-9])6–128/, 'usage.md 仍出现订阅访问密钥 6–128');
  for (const stale of [
    '保存后只在一次性链接中展示',
    '在一次性面板复制',
    '从一次性面板复制',
    '一次性订阅链接尚未复制',
    '代理订阅一次性链接',
  ]) {
    assert.ok(!usage.includes(stale), `usage.md 仍残留过时订阅提示：${stale}`);
  }
  assert.match(usage, /\/install\/<id>` 一次性链接/, '主机安装一次性短链接仍应保留');

  assert.match(usage, /设置 → 服务与集成 → 数据备份/);
  assert.doesNotMatch(usage, /设置 → 服务 → 数据备份/);
  assert.doesNotMatch(usage, /管理端不提供备份浏览、下载/);
  assert.match(usage, /自动备份与异地副本/);
  assert.match(usage, /BACKUP_PASSPHRASE/);
  assert.match(usage, /TTY/);
  assert.match(usage, /绝对路径/);
  assert.match(usage, /--force/);
  assert.match(usage, /--allow-data-root/);
});

test('P0-5/A2/F13 usage 与 ai-model-types：TTS 配置入口、旧键边界与预算保留', () => {
  const usage = read('docs/usage.md');
  const types = read('docs/ai-model-types.md');

  assert.match(usage, /TTS 上游配置/);
  for (const provider of ['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax']) {
    assert.ok(usage.includes(provider), `usage.md 缺少 TTS provider ${provider}`);
  }
  assert.match(usage, /仅 `http-chunked`，不支持 `sse`/);
  assert.doesNotMatch(usage, /TTS 供应商配置暂未开放/);
  assert.match(usage, /非 TTS 资源/);
  assert.match(usage, /缺\/非法 provider/);
  assert.match(usage, /整对象替换/);
  assert.match(usage, /升级启动时一次性幂等整理 TTS 配置/);
  assert.match(usage, /置 `enabled=0` 并标记「需重新配置 provider」/);
  assert.match(usage, /tts_resource_needs_resave` 502 特判已移除/);
  assert.match(usage, /voices\/formats\/sampleRates\/strictVoices\/speaker/);
  assert.doesNotMatch(usage, /未知旧键原样保留/);
  assert.doesNotMatch(usage, /需重新保存/);

  assert.match(usage, /资源级预算已移除/);
  assert.match(usage, /`GET\/PUT \/api\/v1\/resources\/:id\/ai-budget` 接口已移除并返回 404/);
  assert.match(usage, /模型抽屉的模型行预算只保存\/回读\/版本\/审计，不执行/);
  assert.match(usage, /聚合预算的软\/硬限额与告警口径不变/);
  assert.doesNotMatch(usage, /旧值只读保留/);

  assert.match(types, /`capabilities`、资源级预算与行级 `typeConfig` 仍冻结移除/);
  assert.match(types, /显示资源级「TTS 上游配置」/);
  assert.match(types, /`protocol` 仅支持 `http-chunked`，不支持 `sse`/);
  assert.doesNotMatch(types, /(^|[^不])支持\s*`?sse`?/i, 'ai-model-types 不得宣称 TTS 支持 sse');
  assert.match(types, /整对象替换/);
  assert.match(types, /升级启动时一次性幂等整理/);
  assert.match(types, /voices\/formats\/sampleRates\/strictVoices\/speaker/);
  assert.doesNotMatch(types, /未知旧键原样保留/);
  assert.doesNotMatch(types, /启动迁移会为旧资源回填/);
  assert.match(types, /资源级 `ai_type_config` 用于 TTS 资源级白名单配置/);
});

test('资源级 ai-budget 接口文档口径：已移除 404，仅保留模型行与聚合预算', () => {
  const usage = read('docs/usage.md');
  const types = read('docs/ai-model-types.md');
  for (const text of [usage, types]) {
    const lines = text
      .split('\n')
      .filter((line) => line.includes('/api/v1/resources/:id/ai-budget'));
    assert.ok(lines.length > 0, '文档应说明资源级 ai-budget 接口已移除');
    for (const line of lines) {
      assert.match(
        line,
        /`GET\/PUT \/api\/v1\/resources\/:id\/ai-budget`[^\n]*404|接口已移除并返回 404/,
      );
      assert.doesNotMatch(line, /返回 405|返回 400|旧值只读保留/);
    }
  }
  assert.match(types, /模型级预算 `ai_models\[i\]\.budget`[^\n]*不执行/);
  assert.match(types, /聚合预算继续执行/);
});

test('D4/D5 文档口径：旧视频 ID 失效、TTS 旧结构、通知旧类型清理与访问令牌明文不落库', () => {
  const usage = read('docs/usage.md');
  const types = read('docs/ai-model-types.md');
  const schema = read('docs/schema-3.0.md');
  const enSecurity = read('docs/en/security.md');
  const enDeployment = read('docs/en/deployment.md');
  const archivedUpgrade = 'docs/archive/migrations/3.0-upgrade.md';
  const upgrade = fs.existsSync(archivedUpgrade) ? read(archivedUpgrade) : '';

  assert.match(usage, /视频任务 ID/);
  assert.match(usage, /旧 v1 签名、旧视频任务\/旧链接/);
  assert.match(usage, /统一返回 404「视频任务不存在」/);

  assert.doesNotMatch(usage, /可在设置页删除或转换/);
  assert.match(usage, /旧类型渠道行与旧\/孤儿去重状态/);
  assert.match(usage, /历史发送记录保留只读/);
  assert.match(usage, /不提供删除或转换入口/);

  for (const [name, text] of [
    ['usage', usage],
    ['ai-model-types', types],
    ['schema-3.0', schema],
  ] as const) {
    assert.doesNotMatch(text, /旧单厂商结构/, `${name} 不得把旧单厂商结构统一描述为停用`);
    assert.match(text, /无法解析配置/, `${name} 应列出无法解析配置的停用条件`);
    assert.match(text, /volc-tts/, `${name} 应列出旧 volc-tts 端点停用条件`);
    assert.match(text, /speaker/, `${name} 应说明 speaker 等废弃键清理`);
  }

  assert.doesNotMatch(usage, /旧列仅作非鉴权镜像/);
  assert.doesNotMatch(schema, /旧列仅作非鉴权镜像/);
  assert.match(usage, /迁移成功后旧列 `aggregates\.access_token` 清空为 NULL/);
  assert.match(schema, /迁移成功后清空为 NULL|成功后清空为 NULL/);

  assert.match(enSecurity, /Legacy cleanup and invalidated IDs/);
  assert.match(enSecurity, /only v2 signed IDs/);
  assert.match(enSecurity, /TTS configuration/);
  assert.match(enSecurity, /no delete\/convert entry/);
  assert.doesNotMatch(enSecurity, /non-authentication mirror/);
  assert.match(
    enDeployment,
    /--recover-rollback` restores the database together with any kept `-wal`\/`-shm`\/`-journal` sidecars/,
  );
  assert.match(enDeployment, /backups\/pre-restore-recover-\*/);
  assert.match(enDeployment, /rolls the target back if replacement or verification fails/);
  if (upgrade) {
    assert.match(upgrade, /backups\/pre-restore-recover-\*/);
    assert.match(upgrade, /校验含 WAL/);
  }
});

test('F17 D 批文档：secret.key 空库不自动生成与加密范围', () => {
  const readme = read('README.md');
  const readmeEn = read('README.en.md');
  const usage = read('docs/usage.md');
  const deployment = read('docs/en/deployment.md');
  const security = read('docs/en/security.md');

  assert.match(readme, /首次启动只初始化数据库，不会自动生成 `data\/secret\.key`/);
  for (const needle of [
    '聚合访问密钥',
    '订阅访问令牌',
    'TOTP 密钥与恢复码/登录挑战 HMAC',
    '自动备份异地副本 WebDAV 凭据',
  ]) {
    assert.ok(readme.includes(needle), `README.md 缺少 secret.key 加密范围：${needle}`);
  }
  assert.match(readme, /聚合与 MCP 聚合版本快照为脱敏明文/);
  assert.match(readme, /失败关闭/);
  assert.match(readme, /单版本入库上限 1 MiB/);
  assert.match(readmeEn, /does not generate `secret\.key` automatically/);
  assert.match(readmeEn, /subscription access tokens/);
  assert.match(readmeEn, /TOTP secrets and off-site backup WebDAV credentials/);
  assert.match(readmeEn, /Aggregate and MCP aggregate version snapshots are redacted plaintext/);
  assert.match(
    deployment,
    /`data\/secret\.key` is not created automatically on first initialization/,
  );
  assert.doesNotMatch(deployment, /is created on first initialization/);
  assert.match(deployment, /subscription access tokens/);
  assert.match(deployment, /off-site backup WebDAV credentials/);
  assert.match(security, /32-byte AES-256-GCM key/);
  assert.match(security, /Aggregate and MCP aggregate version snapshots are redacted plaintext/);
  assert.match(security, /does not create `secret\.key` automatically/);
  assert.match(usage, /`secret\.key` 不会在空库首次启动时自动生成/);
  for (const needle of [
    '加密保存 AI 工作台 Key、AI 模型上游 Key、通知渠道配置、资源版本 payload、聚合访问密钥',
    '订阅访问令牌',
    'MCP 服务器/聚合配置',
    'TOTP 密钥（含待启用）',
    'WebDAV 用户名/密码',
  ]) {
    assert.ok(usage.includes(needle), `usage.md 缺少 secret.key 加密范围：${needle}`);
  }
  assert.match(
    usage,
    /聚合与 MCP 聚合版本快照（`aggregate_versions\.config_json` \/ `mcp_aggregation_versions\.config_json`）为脱敏明文/,
  );
  assert.match(usage, /内部占位 `⟦••••⟧`（非敏感值）/);
});

test('F17 D 批文档：镜像 bundle 路径、在线快照导出与 AI 8 类/11 协议', () => {
  const readme = read('README.md');
  const readmeEn = read('README.en.md');
  const usage = read('docs/usage.md');
  const deployment = read('docs/en/deployment.md');
  assert.match(usage, /内置引擎依赖镜像内的 `dist\/substore\/sub-store\.bundle\.cjs`/);
  assert.doesNotMatch(usage, /内置引擎依赖镜像内的 `substore\/sub-store\.bundle\.cjs`/);
  assert.match(
    deployment,
    /Settings → Service and integrations → Data backup offers a one-time manual online snapshot download/,
  );
  assert.match(
    deployment,
    /does not offer browsing, downloading, deleting, renaming, restoring or decrypting automated backup packages/,
  );
  assert.match(readme, /8 类模型（对话\/向量\/重排\/语音合成\/语音识别\/图像\/视频\/审核）/);
  assert.match(readme, /11 种内置协议预设/);
  assert.match(
    readmeEn,
    /8 model types \(chat, embedding, rerank, TTS, ASR, image, video and moderation\)/,
  );
  assert.match(readmeEn, /11 built-in endpoint\/protocol presets/);
  assert.match(
    usage,
    /可同时服务 8 类模型（对话\/向量\/重排\/语音合成\/语音识别\/图像\/视频\/审核）/,
  );
  assert.match(
    usage,
    /类型（模型行） \| 8 类之一（对话\/向量\/重排\/语音合成\/语音识别\/图像\/视频\/审核）/,
  );
});

test('F17 D 批文档：分页/主机筛选/B6 导出与门禁/a11y 口径', () => {
  const usage = read('docs/usage.md');
  const standards = read('docs/coding-standards.md');
  const debt = read('docs/tech-debt.md');
  assert.match(usage, /默认每页 50、上限 200、空集合 `totalPages=1`/);
  assert.match(usage, /书源体检面板保留每页 20 条/);
  assert.match(usage, /资源校验问题列表服务端分页，资源页横幅只预览前 5 条并显示问题总数/);
  assert.match(usage, /聚合版本历史服务端分页默认每页 20 个并显示总数/);
  assert.match(usage, /搜索匹配名称、分组、IP 或标签/);
  assert.match(
    usage,
    /到期筛选（全部 \/ 7 天内到期 \/ 过期 \/ 未设置，按站点本地日期自然日，7 天内到期含今天）/,
  );
  assert.match(usage, /「匹配 N 台（全部 M 台）」/);
  assert.match(usage, /名称、分组、到期与标签用于列表搜索与筛选/);
  assert.match(usage, /卡片到期状态文案为「过期」/);
  assert.match(usage, /`X-Export-Truncated`（`true`\/`false`）与 `X-Export-Rows`/);
  assert.match(usage, /导出达到 10,000 行上限，文件只含前 10,000 行/);
  assert.doesNotMatch(debt, /前端列表硬编码 `pageSize=200`/);
  assert.doesNotMatch(debt, /测试\/运行临时目录残留/);
  assert.doesNotMatch(debt, /本地 e2e 产物无保留策略/);
  assert.match(debt, /390×844 × 浅\/深色/);
  assert.match(
    standards,
    /15 个页面默认态（`#\/login`、`#\/`、`#\/aggregates`、`#\/settings`、`#\/logs`、`#\/mcp`、`#\/plugins`、`#\/ai`/,
  );
  assert.match(standards, /`npm run format:check:all`/);
  assert.match(standards, /`npm run check:tmp-residue`/);
  assert.match(standards, /`npm run check:skip-baseline`/);
  assert.match(standards, /`resolveBase\(cwd, env = process\.env\)` 是唯一实现/);
});

test('D2 文档口径：规则 AdGuard/OPML/校验/整包密钥/采样/日志/复制', () => {
  const usage = read('docs/usage.md');
  assert.match(usage, /规则聚合「规则格式预览」默认打开 AdGuard 并默认策略 `REJECT`/);
  assert.match(usage, /不再有「合并策略」或 `merge` \/ `dedupe` 选项/);
  assert.match(usage, /显示前 200 \/ 共 N 条/);
  assert.match(usage, /`strategy=merge` \/ `strategy=dedupe` 均回落 `REJECT`/);
  assert.match(usage, /关闭状态下仍可展开查看保留期内历史样本（只读，不触发开启采样或写入）/);
  assert.match(usage, /范围写入 `sampleRange`/);
  assert.match(usage, /切换标签遇到目标不支持的 `range`/);
  assert.match(usage, /整包编辑器「基础」分区内嵌真实访问密钥面板/);
  assert.match(usage, /不静默复制无 token 地址/);
  assert.match(usage, /合法空清单（空内容或 `feeds` 为空）在校验中计为 clean/);
  assert.match(usage, /错误数降序 → 警告数降序 → id 升序/);
  assert.doesNotMatch(usage, /模型列表为空\/超过 50/);
  assert.match(usage, /同一 `BEGIN IMMEDIATE` 事务内原子写入/);
  assert.match(usage, /副本名称剥离控制字符、trim 后总长 ≤80/);
  assert.match(usage, /扩展名 `\.opml`、MIME `application\/xml`/);
  assert.match(
    usage,
    /含 `DOCTYPE` \/ `ENTITY` 的 XML 在 DOM 解析前阻断|含 `DOCTYPE` \/ `ENTITY` 的 XML 在 DOM 解析前拒绝/,
  );
  assert.match(usage, /`usage` 与旧 `per_token` 显示「按量」/);
});

test('D 批 3/3 文档事实：聚合版本历史、密钥维度限额与失败归因', () => {
  const usage = read('docs/usage.md');
  const types = read('docs/ai-model-types.md');
  const arch = read('docs/architecture.md');
  const schema = read('docs/schema-3.0.md');
  for (const term of [
    '#### 4.10 聚合版本历史（7 类普通聚合 + MCP 聚合）',
    '聚合版本历史服务端分页默认每页 20 个并显示总数',
    '按访问密钥用量、导出与密钥级限额（D 批 3/3）',
    '失败链路归因（D 批 3/3）',
    '不回算启用前同周期用量',
    'mcp_aggregation_versions',
  ]) {
    assert.ok(usage.includes(term), `usage.md 缺少：${term}`);
  }
  for (const term of [
    '密钥级费用/用量限额（D 批 3/3）',
    '按访问密钥用量与导出（D 批 3/3）',
    '### 4.13 失败链路归因（D 批 3/3）',
    'retried=true|false',
  ]) {
    assert.ok(types.includes(term), `ai-model-types.md 缺少：${term}`);
  }
  for (const term of [
    '71 张表',
    'mcp_aggregation_versions',
    'detail.attribution',
    'subscription_speedtest_results',
    'ai_trigger_delivery_records',
    'ai_workbench_outputs',
  ]) {
    assert.ok(arch.includes(term), `architecture.md 缺少：${term}`);
  }
  assert.equal(
    arch.includes('plugin_aggregate_bindings'),
    false,
    'architecture.md 不得再列 L1 绑定表',
  );
  for (const term of [
    '001–022',
    '010_plugins',
    '011_plugin_host',
    '012_drop_l1_plugins',
    'host_plugins',
    'host_plugin_versions',
    'host_plugin_configs',
    'key_budgets_mcp_versions',
    'mcp_aggregation_versions',
    'budget_json',
  ]) {
    assert.ok(schema.includes(term), `schema-3.0.md 缺少：${term}`);
  }
});
