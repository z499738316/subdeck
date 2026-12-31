/*
 * TVBox 批量写提案工具声明（Phase 4 批 6）：非路由来源（source='tool'）两件。
 * - `merge_tvbox_sites`：kind=merge / risk=write / elevated（高危，二次确认）；
 * - `remove_tvbox_sites`：kind=batch / risk=delete / elevated=false（删除类天然二次确认）；
 * - 入参封闭且嵌套结构全部放在 body 下（分发器顶层仅支持标量）：`id` / `expectedRevision` / `body`；
 * - 字段名避开入参黑名单与落库残留词根（使用 alias / link / siteType / aliases，不出现 key / keys / url）；
 * - 数量 / 长度上限由域 dryRun 复核（分发器不执行 minItems / maxItems / pattern）；
 * - 描述面向站长、不含内部路径、敏感词与地址样式。
 */
type Schema = Record<string, unknown>;
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const NUMERIC_ID = int({ minimum: 1, maximum: 999_999_999_999 });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

export type TvboxWriteToolName = 'merge_tvbox_sites' | 'remove_tvbox_sites';

export const TVBOX_WRITE_TOOL_NAMES: readonly TvboxWriteToolName[] = Object.freeze([
  'merge_tvbox_sites',
  'remove_tvbox_sites',
]);

export const NON_ROUTE_TVBOX_PATH_PREFIX = 'tool:tvbox/';

export interface TvboxWriteToolOperation {
  method: 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  risk: 'write' | 'delete';
  elevated: boolean;
  source: 'tool';
}

export const TVBOX_WRITE_TOOL_OPERATIONS: Readonly<
  Record<TvboxWriteToolName, TvboxWriteToolOperation>
> = Object.freeze({
  merge_tvbox_sites: {
    method: 'PUT',
    path: `${NON_ROUTE_TVBOX_PATH_PREFIX}merge`,
    operationId: 'aiWorkbenchToolTvboxMerge',
    risk: 'write',
    elevated: true,
    source: 'tool',
  },
  remove_tvbox_sites: {
    method: 'DELETE',
    path: `${NON_ROUTE_TVBOX_PATH_PREFIX}remove`,
    operationId: 'aiWorkbenchToolTvboxRemove',
    risk: 'delete',
    elevated: false,
    source: 'tool',
  },
});

/** 合并站点输入（封闭键）：alias 映射为配置正文的站点标识，api 为接口地址。 */
const SITE_INPUT_SCHEMA: Schema = obj({
  alias: str({
    maxLength: 40,
    description: '站点标识（可选，字母数字下划线，最多 40 字；省略时由服务端生成）',
  }),
  name: str({ minLength: 1, maxLength: 80, description: '站点名称，最多 80 字' }),
  api: str({ minLength: 1, maxLength: 4000, description: '站点接口地址' }),
  siteType: int({ enum: [0, 1, 3], description: '站点类型枚举：0、1 或 3' }),
  searchable: int({ enum: [0, 1], description: '是否可搜索（0 或 1）' }),
  quickSearch: int({ enum: [0, 1], description: '是否快捷搜索（0 或 1）' }),
  filterable: int({ enum: [0, 1], description: '是否可筛选（0 或 1）' }),
  ext: str({ maxLength: 4000, description: '扩展参数，最多 4000 字' }),
  logo: str({ maxLength: 4000, description: '站点图标地址（可选）' }),
});

/** 合并直播源输入（封闭键）：link 映射为配置正文的直播源地址。 */
const LIVE_INPUT_SCHEMA: Schema = obj({
  name: str({ minLength: 1, maxLength: 80, description: '直播源名称，最多 80 字' }),
  link: str({ minLength: 1, maxLength: 4000, description: '直播源地址' }),
  logo: str({ maxLength: 4000, description: '直播源图标地址（可选）' }),
  epg: str({ maxLength: 4000, description: '节目单地址（可选）' }),
});

const MERGE_BODY_SCHEMA: Schema = obj(
  {
    sites: {
      type: 'array',
      maxItems: 100,
      items: SITE_INPUT_SCHEMA,
      description: '要合并的站点列表（最多 100 个，可省略）',
    },
    lives: {
      type: 'array',
      maxItems: 50,
      items: LIVE_INPUT_SCHEMA,
      description: '要合并的直播源列表（最多 50 个，可省略）',
    },
    summary: str({ maxLength: 200, description: '可选变更摘要，最多 200 字' }),
  },
  [],
);

const REMOVE_BODY_SCHEMA: Schema = obj(
  {
    aliases: {
      type: 'array',
      maxItems: 100,
      items: str({ minLength: 1, maxLength: 40 }),
      description: '按站点标识匹配的清单（每项 1 到 40 字）',
    },
    apis: {
      type: 'array',
      maxItems: 100,
      items: str({ minLength: 1, maxLength: 4000 }),
      description: '按接口地址匹配的清单（归一化后比较）',
    },
    names: {
      type: 'array',
      maxItems: 100,
      items: str({ minLength: 1, maxLength: 80 }),
      description: '按站点名称匹配的清单（去首尾空白后比较）',
    },
    summary: str({ maxLength: 200, description: '可选变更摘要，最多 200 字' }),
  },
  [],
);

export const TVBOX_WRITE_TOOL_INPUT_SCHEMAS: Readonly<Record<TvboxWriteToolName, Schema>> =
  Object.freeze({
    merge_tvbox_sites: obj(
      { id: NUMERIC_ID, expectedRevision: int({ minimum: 1 }), body: MERGE_BODY_SCHEMA },
      ['id', 'expectedRevision', 'body'],
    ),
    remove_tvbox_sites: obj(
      { id: NUMERIC_ID, expectedRevision: int({ minimum: 1 }), body: REMOVE_BODY_SCHEMA },
      ['id', 'expectedRevision', 'body'],
    ),
  });

export const TVBOX_WRITE_TOOL_DESCRIPTIONS: Readonly<Record<TvboxWriteToolName, string>> =
  Object.freeze({
    merge_tvbox_sites:
      '生成把站点和直播源合并进已有单仓 TVBox 配置的提案（高危：改写源内容并公开发布，需二次确认）；重复项自动跳过，结果由管理员确认后生效',
    remove_tvbox_sites:
      '生成从已有单仓 TVBox 配置批量删除站点的提案（删除类：执行前保留脱敏快照，需二次确认）；按站点标识、接口地址或名称匹配，直播源不受影响',
  });

export function isTvboxWriteToolName(value: unknown): value is TvboxWriteToolName {
  return typeof value === 'string' && (TVBOX_WRITE_TOOL_NAMES as readonly string[]).includes(value);
}
