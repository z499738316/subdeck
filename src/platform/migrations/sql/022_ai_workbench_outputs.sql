-- 迁移 022：AI 工作台产出数据模型。
-- 用途：建产出表 ai_workbench_outputs（看板组件 widget / 报表订阅 report / 事故复盘 postmortem
-- 三类产出对象）。创建 / 修改 / 删除 / 启停经提案框架（非路由写提案工具）；启用后受总开关
-- 控制由执行引擎写入 content / last_generated_at（报表全文与复盘取证草稿；看板组件恒空）；
-- 产出没有独立写 REST 端点；只读接口为列表 / 详情 / 读数（详情派生渠道名称与关联事件显示）。
-- 隐私口径：保存标题、类型、定义（含复盘正文）、计划、投递配置与生成物正文；不含任何凭据、
-- 渠道地址或密钥——delivery 只存渠道编号列表（{ channelIds, deepLink }），content 只存生成物
-- 正文；任何写路径与投影都不写入凭据；definition 为封闭形状（受控指标键 / 展示枚举 / 报告
-- 枚举 / 复盘正文），不存任意 SQL 或表达式。
-- 约束：type / enabled 枚举 CHECK 带 DEFAULT（2.10.2 迁移器自增探针只插无默认值列，迁移
-- 015/016/017/019 同判例）；title NOT NULL UNIQUE 且 1–64 字符（跨类型全库唯一，按名称口述
-- 定位的唯一依据）；definition / delivery NOT NULL DEFAULT '{}' 带长度 CHECK（数据库层按字符数
-- 兜底：definition ≤ 131072 字符（64 KiB 字节上限的宽松字符回退）、delivery ≤ 8192 字符
-- （4096 字节上限的宽松字符回退，与迁移 019 JSON 字段同写法）；服务层按 UTF-8 字节校验）；
-- schedule 可空 1–512 字符（仅 report 使用，语法清单见 docs/ai-workbench-mcp.md）；
-- content 可空 ≤ 131072 字符（128 KiB 字符回退，服务层按 128 KiB 字节上限拒绝超限、不截断）；
-- last_generated_at 可空非负；created_by 可空（经提案写入 'proposal'）；时间戳 INTEGER 毫秒非负 CHECK。
-- 索引：idx_ai_workbench_outputs_type(type, enabled)（草案唯一索引；本表无外键、不引用渠道表
-- 或状态事件表——delivery.channelIds 与 definition.sourceEventId 只在 JSON 内按编号存在，
-- 数据库无外键；创建 / 修改 / 启用与生成前复核对编号存在性校验，只读详情派生显示悬空状态）。
-- 回滚口径：本批为建表类（只新增表与索引，不改既有表）；回退到不含本迁移的旧镜像按生产
-- 统一口径必须成对恢复发布前 subdeck.db 与 secret.key、迁移必跑、禁止只退镜像
-- （docs/schema-3.0.md §10；建表类「仅退镜像技术上安全」如实登记，是否放宽由 4.38.0 发版单
-- 裁决）；不提供自动回滚迁移；手工回退仅限演练环境并按表 / 索引名字面量逆序操作（先删索引
-- idx_ai_workbench_outputs_type，再删表 ai_workbench_outputs，删 022 迁移记录后重放）；
-- 禁止按 ai_ 前缀 / 通配清理（库内存在 ai_upstream_keys 等含密钥表）。

CREATE TABLE ai_workbench_outputs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  type              TEXT NOT NULL DEFAULT 'widget' CHECK (
                      type IN ('widget', 'report', 'postmortem')),
  title             TEXT NOT NULL UNIQUE CHECK (
                      length(title) >= 1 AND length(title) <= 64),
  definition        TEXT NOT NULL DEFAULT '{}' CHECK (
                      length(definition) >= 2 AND length(definition) <= 131072),
  schedule          TEXT CHECK (
                      schedule IS NULL OR (length(schedule) >= 1 AND length(schedule) <= 512)),
  delivery          TEXT NOT NULL DEFAULT '{}' CHECK (
                      length(delivery) >= 2 AND length(delivery) <= 8192),
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_generated_at INTEGER CHECK (last_generated_at IS NULL OR last_generated_at >= 0),
  content           TEXT CHECK (content IS NULL OR length(content) <= 131072),
  created_by        TEXT,
  created_at        INTEGER NOT NULL DEFAULT 0 CHECK (created_at >= 0),
  updated_at        INTEGER NOT NULL DEFAULT 0 CHECK (updated_at >= 0)
);

CREATE INDEX idx_ai_workbench_outputs_type
  ON ai_workbench_outputs(type, enabled);
