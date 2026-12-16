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
  const upgrade = read('docs/migrations/3.0-upgrade.md');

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
  assert.match(upgrade, /backups\/pre-restore-recover-\*/);
  assert.match(upgrade, /校验含 WAL/);
});
